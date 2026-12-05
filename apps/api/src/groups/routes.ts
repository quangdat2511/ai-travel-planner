import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import type { AccountRepository } from '../auth/accounts.js';
import {
  type Caller,
  newSessionToken,
  SESSION_LIFETIME_MS,
  type SessionStore,
} from '../auth/sessions.js';
import {
  characters,
  jsonBodyLater,
  readMoney,
  readObjectBody,
  requiredString,
  sendInvalidBody,
  unknownFields,
} from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { noStore, notAllowed, pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import type { Group, GroupChanges, GroupMember, GroupRepository } from './repository.js';

// docs/contract/groups.md and docs/contract/put-spending-cap.md. The user id of every action
// comes from the session. A path id is only compared with it, never trusted.

export interface GroupRouteDeps {
  groups: GroupRepository;
  accounts: AccountRepository;
  sessions: SessionStore;
  now: () => Date;
  newId?: () => string;
}

/** An invite lasts 7 days, as a session does (groups.md, section 3). */
const INVITE_LIFETIME_MS = SESSION_LIFETIME_MS;

const NO_GROUP = 'There is no group with this id that you are a member of.';

/** Mounted at /v1/groups. */
export function groupsRouter(deps: GroupRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router
    .route('/')
    .get((req, res) => listGroups(deps, req, res))
    .post(jsonBodyLater, (req, res) => createGroup(deps, req, res))
    .all(notAllowed('GET, HEAD, POST'));
  router
    .route('/:groupId')
    .get((req, res) => getGroup(deps, req, res))
    .patch(jsonBodyLater, (req, res) => patchGroup(deps, req, res))
    .all(notAllowed('GET, HEAD, PATCH'));
  router
    .route('/:groupId/invites')
    .post((req, res) => makeInvite(deps, req, res))
    .all(notAllowed('POST'));
  router
    .route('/:groupId/members/:userId/spending-cap')
    .put(jsonBodyLater, (req, res) => putSpendingCap(deps, req, res))
    .all(notAllowed('PUT'));
  return router;
}

/** Mounted at /v1/invites. */
export function invitesRouter(deps: GroupRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router
    .route('/:token/accept')
    .post((req, res) => acceptInvite(deps, req, res))
    .all(notAllowed('POST'));
  return router;
}

async function createGroup(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['name', 'budgetVnd'], errors);
  const name = readName(body, errors);
  const budgetVnd = 'budgetVnd' in body ? readMoney(body, 'budgetVnd', errors) : null;
  if (errors.length > 0 || name === null || budgetVnd === undefined) {
    sendInvalidBody(res, errors);
    return;
  }

  const group = await deps.groups.create({
    id: (deps.newId ?? randomUUID)(),
    name,
    budgetVnd,
    ownerId: caller.session.userId,
    createdAt: deps.now(),
  });
  res.status(201).json(await groupView(deps, group));
}

async function listGroups(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const groups = await deps.groups.listForMember(caller.session.userId);
  res.json({ items: await Promise.all(groups.map((group) => groupView(deps, group))) });
}

async function getGroup(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const group = await memberGroup(deps, caller, req, res);
  if (group === null) return;
  res.json(await groupView(deps, group));
}

async function patchGroup(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const group = await memberGroup(deps, caller, req, res);
  if (group === null) return;
  if (group.ownerId !== caller.session.userId) {
    sendProblem(res, 'forbidden', 'Only the owner of the group can change its name or its total.');
    return;
  }
  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['name', 'budgetVnd'], errors);
  const changes: GroupChanges = {};
  if ('name' in body) {
    const name = readName(body, errors);
    if (name !== null) changes.name = name;
  }
  if ('budgetVnd' in body) {
    const budgetVnd = readMoney(body, 'budgetVnd', errors);
    if (budgetVnd !== undefined) changes.budgetVnd = budgetVnd;
  }
  if (errors.length === 0 && !('name' in body) && !('budgetVnd' in body)) {
    errors.push({ parameter: 'body', detail: 'Send name, budgetVnd or both.' });
  }
  if (errors.length > 0) {
    sendInvalidBody(res, errors);
    return;
  }

  const updated = await deps.groups.update(group.id, changes);
  if (updated === null) {
    sendProblem(res, 'group-not-found', NO_GROUP);
    return;
  }
  res.json(await groupView(deps, updated));
}

async function makeInvite(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  const now = deps.now();
  const caller = await requireCaller(req, res, deps.sessions, now);
  if (caller === null) return;
  const group = await memberGroup(deps, caller, req, res);
  if (group === null) return;

  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + INVITE_LIFETIME_MS);
  await deps.groups.createInvite(token, {
    groupId: group.id,
    createdBy: caller.session.userId,
    expiresAt,
  });
  res.status(201).json({ token, groupId: group.id, expiresAt: cityInstant(expiresAt) });
}

async function acceptInvite(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  const now = deps.now();
  const caller = await requireCaller(req, res, deps.sessions, now);
  if (caller === null) return;

  const invite = await deps.groups.findInvite(pathParam(req, 'token'));
  const group =
    invite === null || invite.expiresAt.getTime() <= now.getTime()
      ? null
      : await deps.groups.addMember(invite.groupId, caller.session.userId, now);
  if (group === null) {
    sendProblem(
      res,
      'invite-not-found',
      'This invite does not exist, or it expired. Ask a member of the group for a new link.',
    );
    return;
  }
  res.json(await groupView(deps, group));
}

async function putSpendingCap(deps: GroupRouteDeps, req: Request, res: Response): Promise<void> {
  // The order of checks is section 3 of put-spending-cap.md: session, group, user id, body.
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const group = await memberGroup(deps, caller, req, res);
  if (group === null) return;
  if (pathParam(req, 'userId') !== caller.session.userId) {
    sendProblem(res, 'forbidden', 'A member sets only their own spending cap.');
    return;
  }
  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['spendingCapVnd'], errors);
  const spendingCapVnd = readMoney(body, 'spendingCapVnd', errors);
  if (errors.length > 0 || spendingCapVnd === undefined) {
    sendInvalidBody(res, errors);
    return;
  }

  const member = await deps.groups.setSpendingCap(group.id, caller.session.userId, spendingCapVnd);
  if (member === null) {
    sendProblem(res, 'group-not-found', NO_GROUP);
    return;
  }
  const [view] = await memberViews(deps, group.ownerId, [member]);
  res.json(view);
}

/** The group of the path, or null after a 404 when the caller is not one of its members. */
async function memberGroup(
  deps: GroupRouteDeps,
  caller: Caller,
  req: Request,
  res: Response,
): Promise<Group | null> {
  const group = await deps.groups.find(pathParam(req, 'groupId'));
  if (group?.members.some((member) => member.userId === caller.session.userId) !== true) {
    sendProblem(res, 'group-not-found', NO_GROUP);
    return null;
  }
  return group;
}

function readName(body: Record<string, unknown>, errors: ParameterError[]): string | null {
  const raw = requiredString(body, 'name', errors);
  if (raw === null) return null;
  const name = raw.trim();
  if (characters(name) < 1 || characters(name) > 60) {
    errors.push({ parameter: 'name', detail: 'Use 1 to 60 characters, not only spaces.' });
    return null;
  }
  return name;
}

/** Names every field. A member shows the display name of the account, never the email. */
async function groupView(deps: GroupRouteDeps, group: Group): Promise<Record<string, unknown>> {
  return {
    id: group.id,
    name: group.name,
    budgetVnd: group.budgetVnd,
    ownerId: group.ownerId,
    members: await memberViews(deps, group.ownerId, group.members),
    createdAt: cityInstant(group.createdAt),
  };
}

async function memberViews(
  deps: GroupRouteDeps,
  ownerId: string,
  members: readonly GroupMember[],
): Promise<Record<string, unknown>[]> {
  const accounts = await Promise.all(members.map((m) => deps.accounts.findById(m.userId)));
  return members.flatMap((member, index) => {
    const account = accounts[index];
    if (account === null || account === undefined) return [];
    return [
      {
        userId: member.userId,
        displayName: account.displayName,
        spendingCapVnd: member.spendingCapVnd,
        isOwner: member.userId === ownerId,
      },
    ];
  });
}
