import { createHash, randomBytes } from 'node:crypto';
import type { SqlClient } from '../db/db.js';

export const ROLES = ['traveler', 'business', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Session {
  userId: string;
  role: Role;
  expiresAt: Date;
}

/** A session lasts 7 days from the sign-in (docs/contract/auth.md, section 3). */
export const SESSION_LIFETIME_MS = 7 * 24 * 3_600_000;

// The session is the only source of the user id, for every route and every tool of the agent.
export interface SessionStore {
  /** Returns an expired session too. The caller compares `expiresAt` with its own clock. */
  find(token: string): Promise<Session | null>;
  /** Creates a session only for the password version that was verified. */
  create(token: string, session: Session, passwordVersion?: number): Promise<boolean>;
  /** Deletes the session of the token. A token without a session is not an error. */
  delete(token: string): Promise<void>;
}

/** 32 random bytes in base64url: 43 characters. */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** The SHA-256 of a session token, in hex. The database stores this hash, never the token. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;
const TOKEN_FORMAT = /^[A-Za-z0-9\-._~+/]+=*$/;

export const SESSION_COOKIE_NAME = 'atp_session';
export const SESSION_HINT_COOKIE_NAME = 'atp_logged_in';

export interface Caller {
  token: string;
  session: Session;
}

function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined || cookieHeader === '') return undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

/**
 * Reads `Authorization: Bearer <token>`, or falls back to the `atp_session` cookie when no
 * `Authorization` header is present. Returns null when neither is present, and 'invalid' when
 * the token is not a live session at `now`.
 */
export async function authenticate(
  header: string | undefined,
  sessions: SessionStore,
  now: number,
  cookieHeader?: string,
): Promise<Caller | null | 'invalid'> {
  let token: string | undefined;
  if (header !== undefined) {
    token = BEARER.exec(header)?.[1];
    if (token === undefined) return 'invalid';
  } else {
    const cookieToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    if (cookieToken === undefined || cookieToken === '') return null;
    if (!TOKEN_FORMAT.test(cookieToken)) return 'invalid';
    token = cookieToken;
  }
  const session = await sessions.find(token);
  if (session === null || session.expiresAt.getTime() <= now) return 'invalid';
  return { token, session };
}

export class InMemorySessionStore implements SessionStore {
  readonly #sessions: Map<string, { session: Session; passwordVersion: number }>;
  readonly #currentPasswordVersion: (userId: string) => number;

  constructor(
    currentPasswordVersion: (userId: string) => number,
    sessions: Record<string, Session> = {},
  ) {
    this.#sessions = new Map(
      Object.entries(sessions).map(([token, session]) => [token, { session, passwordVersion: 0 }]),
    );
    this.#currentPasswordVersion = currentPasswordVersion;
  }

  find(token: string): Promise<Session | null> {
    const stored = this.#sessions.get(token);
    if (stored === undefined) return Promise.resolve(null);
    if (stored.passwordVersion !== this.#currentPasswordVersion(stored.session.userId)) {
      this.#sessions.delete(token);
      return Promise.resolve(null);
    }
    return Promise.resolve(stored.session);
  }

  create(token: string, session: Session, passwordVersion?: number): Promise<boolean> {
    const version = this.#currentPasswordVersion(session.userId);
    if (passwordVersion !== undefined && passwordVersion !== version) return Promise.resolve(false);
    this.#sessions.set(token, { session, passwordVersion: version });
    return Promise.resolve(true);
  }

  delete(token: string): Promise<void> {
    this.#sessions.delete(token);
    return Promise.resolve();
  }
}

export class PostgresSessionStore implements SessionStore {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async find(token: string): Promise<Session | null> {
    const [row] = await this.#db.query<{ user_id: string; role: Role; expires_at: Date }>(
      `SELECT s.user_id, u.role, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.password_version = u.password_version`,
      [hashToken(token)],
    );
    return row === undefined
      ? null
      : { userId: row.user_id, role: row.role, expiresAt: row.expires_at };
  }

  /** The role comes from the account when the session is read, so it is not stored here. */
  async create(token: string, session: Session, passwordVersion?: number): Promise<boolean> {
    const [row] = await this.#db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, password_version)
       SELECT $1, id, $3, password_version FROM users
       WHERE id = $2 AND ($4::integer IS NULL OR password_version = $4)
       RETURNING token_hash`,
      [hashToken(token), session.userId, session.expiresAt, passwordVersion ?? null],
    );
    return row !== undefined;
  }

  async delete(token: string): Promise<void> {
    await this.#db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  }
}
