import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import {
  characters,
  jsonBody,
  jsonBodyLater,
  objectBody,
  onBodyError,
  readObjectBody,
  requiredString,
  sendInvalidBody,
  sendNotAnObject,
  unknownFields,
} from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { noStore, notAllowed, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import { type Interest, INTERESTS } from '../places/catalog.js';
import type { Account, AccountRepository } from './accounts.js';
import type { PasswordResetMailer } from './password-reset-email.js';
import type { PasswordHasher } from './passwords.js';
import {
  hashToken,
  newSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_HINT_COOKIE_NAME,
  SESSION_LIFETIME_MS,
  type SessionStore,
} from './sessions.js';

// Account and session endpoints from docs/contract/auth.md.

export interface AuthRouteDeps {
  accounts: AccountRepository;
  sessions: SessionStore;
  passwords: PasswordHasher;
  passwordResetMailer?: PasswordResetMailer;
  onPasswordResetEmailError?: (error: unknown) => void;
  now: () => Date;
  newId?: () => string;
}

const EMAIL = z.email();
const KNOWN_INTERESTS: ReadonlySet<string> = new Set(INTERESTS);

/** Mounted at /v1/auth. */
export function authRouter(deps: AuthRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  // A sign-in with an unknown email still checks a password, so that it takes as long as a
  // sign-in with a wrong password. The hash has the cost of the real hashes.
  const dummyHash = deps.passwords.hash(newSessionToken());
  router
    .route('/sign-up')
    .post(jsonBody, (req, res) => signUp(deps, req, res))
    .all(notAllowed('POST'));
  router
    .route('/sign-in')
    .post(jsonBody, (req, res) => signIn(deps, req, res, dummyHash))
    .all(notAllowed('POST'));
  router
    .route('/sign-out')
    .post((req, res) => signOut(deps, req, res))
    .all(notAllowed('POST'));
  router
    .route('/forgot-password')
    .post(jsonBody, (req, res) => requestPasswordReset(deps, req, res))
    .all(notAllowed('POST'));
  router
    .route('/reset-password')
    .post(jsonBody, (req, res) => resetPassword(deps, req, res))
    .all(notAllowed('POST'));
  router
    .route('/change-password')
    .post(jsonBody, (req, res) => changePassword(deps, req, res))
    .all(notAllowed('POST'));
  router.use(onBodyError);
  return router;
}

/** Mounted at /v1/me. */
export function meRouter(deps: AuthRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router
    .route('/')
    .get((req, res) => getMe(deps, req, res))
    .all(notAllowed('GET, HEAD'));
  router
    .route('/interests')
    .put(jsonBody, (req, res) => putInterests(deps, req, res))
    .all(notAllowed('PUT'));
  router
    .route('/display-name')
    .put(jsonBodyLater, (req, res) => putDisplayName(deps, req, res))
    .all(notAllowed('PUT'));
  router.use(onBodyError);
  return router;
}

async function signUp(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const body = objectBody(req.body);
  if (body === null) {
    sendNotAnObject(res);
    return;
  }
  const errors: ParameterError[] = [];
  unknownFields(body, ['email', 'password', 'displayName'], errors);
  const email = readEmail(body, errors, true);
  const password = readNewPassword(body, 'password', errors);
  const displayName = readDisplayName(body, errors);
  if (errors.length > 0 || email === null || password === null || displayName === null) {
    sendInvalidBody(res, errors);
    return;
  }

  const now = deps.now();
  const created = await deps.accounts.create({
    id: (deps.newId ?? randomUUID)(),
    email,
    displayName,
    passwordHash: await deps.passwords.hash(password),
    role: 'traveler',
    createdAt: now,
  });
  if (created === 'email-taken') {
    sendProblem(res, 'email-taken', 'Another account uses this email. Sign in instead.');
    return;
  }
  await startSession(deps, req, res, created, now, 201, 0);
}

async function signIn(
  deps: AuthRouteDeps,
  req: Request,
  res: Response,
  dummyHash: Promise<string>,
): Promise<void> {
  const body = objectBody(req.body);
  if (body === null) {
    sendNotAnObject(res);
    return;
  }
  const errors: ParameterError[] = [];
  unknownFields(body, ['email', 'password'], errors);
  const email = readEmail(body, errors, false);
  const password = requiredString(body, 'password', errors);
  if (errors.length > 0 || email === null || password === null) {
    sendInvalidBody(res, errors);
    return;
  }

  const found = await deps.accounts.findForSignIn(email);
  const matches = await deps.passwords.verify(password, found?.passwordHash ?? (await dummyHash));
  if (found === null || !matches) {
    sendProblem(res, 'invalid-credentials', 'The email or the password is wrong.');
    return;
  }
  await startSession(deps, req, res, found.account, deps.now(), 200, found.passwordVersion);
}

async function signOut(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  await deps.sessions.delete(caller.token);
  clearSessionCookies(req, res);
  res.status(204).end();
}

async function requestPasswordReset(
  deps: AuthRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const body = readObjectBody(req, res);
  if (body === null) return;
  const errors: ParameterError[] = [];
  unknownFields(body, ['email'], errors);
  const email = readEmail(body, errors, true);
  if (email === null || errors.length > 0) {
    sendInvalidBody(res, errors);
    return;
  }
  const mailer = deps.passwordResetMailer;
  if (mailer === undefined) {
    sendProblem(
      res,
      'password-recovery-unavailable',
      'Email delivery is unavailable. Try again later.',
    );
    return;
  }
  const token = newSessionToken();
  const recipient = await deps.accounts.issuePasswordReset(email, hashToken(token), deps.now());
  res.status(202).end();
  if (recipient !== null) {
    // Delivery latency and provider errors stay out of the public response.
    void Promise.resolve()
      .then(() => mailer(recipient, token))
      .catch((error: unknown) => {
        deps.onPasswordResetEmailError?.(error);
      });
  }
}

async function resetPassword(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const body = readObjectBody(req, res);
  if (body === null) return;
  const errors: ParameterError[] = [];
  unknownFields(body, ['token', 'newPassword'], errors);
  const token = requiredString(body, 'token', errors);
  if (token !== null && (token.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(token))) {
    errors.push({ parameter: 'token', detail: 'Use the token from the password reset link.' });
  }
  const password = readNewPassword(body, 'newPassword', errors);
  if (token === null || password === null || errors.length > 0) {
    sendInvalidBody(res, errors);
    return;
  }
  const tokenHash = hashToken(token);
  if (await deps.accounts.hasPasswordReset(tokenHash, deps.now())) {
    const passwordHash = await deps.passwords.hash(password);
    if (await deps.accounts.resetPassword(tokenHash, passwordHash, deps.now())) {
      res.status(204).end();
      return;
    }
  }
  sendProblem(res, 'invalid-reset-token', 'Request a new password reset link.');
}

async function changePassword(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const body = readObjectBody(req, res);
  if (body === null) return;
  const errors: ParameterError[] = [];
  unknownFields(body, ['currentPassword', 'newPassword'], errors);
  const currentPassword = requiredString(body, 'currentPassword', errors);
  const newPassword = readNewPassword(body, 'newPassword', errors);
  if (currentPassword === null || newPassword === null || errors.length > 0) {
    sendInvalidBody(res, errors);
    return;
  }
  const id = caller.session.userId;
  const currentHash = await deps.accounts.findPasswordHash(id);
  if (
    currentHash !== null &&
    (await deps.sessions.find(caller.token)) !== null &&
    (await deps.passwords.verify(currentPassword, currentHash))
  ) {
    const newHash = await deps.passwords.hash(newPassword);
    if (await deps.accounts.changePassword(id, currentHash, newHash)) {
      clearSessionCookies(req, res);
      res.status(204).end();
      return;
    }
  }
  sendProblem(res, 'invalid-current-password', 'The current password is wrong.');
}

async function getMe(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const account = await deps.accounts.findById(caller.session.userId);
  if (account === null) {
    clearSessionCookies(req, res);
    sendProblem(res, 'unauthenticated', 'The account of this session no longer exists.');
    return;
  }
  res.json(accountView(account));
}

async function putInterests(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const body = objectBody(req.body);
  if (body === null) {
    sendNotAnObject(res);
    return;
  }
  const errors: ParameterError[] = [];
  unknownFields(body, ['interests'], errors);
  const interests = readInterests(body.interests, errors);
  if (errors.length > 0 || interests === null) {
    sendInvalidBody(res, errors);
    return;
  }

  // The user id comes from the session, never from the request.
  const account = await deps.accounts.setInterests(caller.session.userId, interests);
  if (account === null) {
    sendProblem(res, 'unauthenticated', 'The account of this session no longer exists.');
    return;
  }
  res.json(accountView(account));
}

async function putDisplayName(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['displayName'], errors);
  const displayName = readDisplayName(body, errors);
  if (errors.length > 0 || displayName === null) {
    sendInvalidBody(res, errors);
    return;
  }

  const account = await deps.accounts.setDisplayName(caller.session.userId, displayName);
  if (account === null) {
    sendProblem(res, 'unauthenticated', 'The account of this session no longer exists.');
    return;
  }
  res.json(accountView(account));
}

function clearSessionCookies(req: Request, res: Response): void {
  const base = { sameSite: 'lax' as const, path: '/', secure: req.secure };
  res.clearCookie(SESSION_COOKIE_NAME, { ...base, httpOnly: true });
  res.clearCookie(SESSION_HINT_COOKIE_NAME, { ...base, httpOnly: false });
}

async function startSession(
  deps: AuthRouteDeps,
  req: Request,
  res: Response,
  account: Account,
  now: Date,
  status: 200 | 201,
  passwordVersion: number,
): Promise<void> {
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_MS);
  if (
    !(await deps.sessions.create(
      token,
      { userId: account.id, role: account.role, expiresAt },
      passwordVersion,
    ))
  ) {
    sendProblem(res, 'invalid-credentials', 'The email or the password is wrong.');
    return;
  }
  const base = {
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SESSION_LIFETIME_MS,
    secure: req.secure,
  };
  res.cookie(SESSION_COOKIE_NAME, token, { ...base, httpOnly: true });
  res.cookie(SESSION_HINT_COOKIE_NAME, '1', { ...base, httpOnly: false });
  res
    .status(status)
    .json({ token, expiresAt: cityInstant(expiresAt), account: accountView(account) });
}

/** Names every field, so that a stored field that the contract does not list never leaks. */
function accountView(account: Account): Record<string, unknown> {
  return {
    id: account.id,
    email: account.email,
    displayName: account.displayName,
    role: account.role,
    interests: [...account.interests],
    createdAt: cityInstant(account.createdAt),
  };
}

/** The email without spaces around it, in lowercase. A sign-up also needs a valid address. */
function readEmail(
  body: Record<string, unknown>,
  errors: ParameterError[],
  strict: boolean,
): string | null {
  const raw = requiredString(body, 'email', errors);
  if (raw === null) return null;
  const email = raw.trim().toLowerCase();
  if (strict && (email.length > 254 || !EMAIL.safeParse(email).success)) {
    errors.push({ parameter: 'email', detail: 'Use an email address of 254 characters at most.' });
    return null;
  }
  return email;
}

function readNewPassword(
  body: Record<string, unknown>,
  field: 'password' | 'newPassword',
  errors: ParameterError[],
): string | null {
  const password = requiredString(body, field, errors);
  if (password !== null && (characters(password) < 8 || characters(password) > 128)) {
    errors.push({ parameter: field, detail: 'Use 8 to 128 characters.' });
  }
  return password;
}

function readDisplayName(body: Record<string, unknown>, errors: ParameterError[]): string | null {
  const displayName = requiredString(body, 'displayName', errors)?.trim();
  if (displayName === undefined) return null;
  if (displayName === '' || characters(displayName) > 60) {
    errors.push({ parameter: 'displayName', detail: 'Use 1 to 60 characters, not only spaces.' });
    return null;
  }
  if (/\p{Surrogate}/u.test(displayName) || displayName.includes('\0')) {
    errors.push({
      parameter: 'displayName',
      detail: 'Use valid Unicode text without NUL characters.',
    });
    return null;
  }
  return displayName;
}
function readInterests(value: unknown, errors: ParameterError[]): Interest[] | null {
  if (!Array.isArray(value)) {
    errors.push({
      parameter: 'interests',
      detail: value === undefined ? 'This field is required.' : 'Send an array of interests.',
    });
    return null;
  }
  const seen = new Set<string>();
  const interests: Interest[] = [];
  value.forEach((item: unknown, index) => {
    const parameter = `interests[${String(index)}]`;
    if (typeof item !== 'string' || !KNOWN_INTERESTS.has(item)) {
      errors.push({ parameter, detail: 'This value is not in the interest list.' });
    } else if (seen.has(item)) {
      errors.push({ parameter, detail: 'This value is already in the list.' });
    } else {
      seen.add(item);
      interests.push(item as Interest);
    }
  });
  return interests;
}
