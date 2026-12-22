import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import type { AccountRepository } from '../auth/accounts.js';
import type { SessionStore } from '../auth/sessions.js';
import {
  characters,
  jsonBody,
  onBodyError,
  readObjectBody,
  requiredString,
  sendInvalidBody,
  unknownFields,
} from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { noStore, notAllowed, pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import type { Telemetry } from '../ops/telemetry.js';
import { ID_PATTERN } from '../places/catalog.js';
import type { ModelClient } from '../plans/model-client.js';
import { scoreCompanions } from './matcher.js';
import {
  COMPANION_REPORT_REASONS,
  type CompanionReportReason,
  type CompanionReportRecord,
  type CompanionRepository,
} from './repository.js';

const MAX_NOTE = 500;

export interface CompanionRouteDeps {
  companions: CompanionRepository;
  accounts: Pick<AccountRepository, 'findById'>;
  sessions: SessionStore;
  modelClient: ModelClient | null;
  telemetry?: Telemetry;
  now: () => Date;
  newId?: () => string;
}

/** Mounted at /v1/companions (docs/contract/companions.md). */
export function companionsRouter(deps: CompanionRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);

  router
    .route('/')
    .get((req, res) => listCompanions(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/settings')
    .get((req, res) => getSettings(deps, req, res))
    .put(jsonBody, (req, res) => putSettings(deps, req, res))
    .all(notAllowed('GET, PUT'));
  router
    .route('/blocks')
    .get((req, res) => listBlocks(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/:userId/block')
    .post((req, res) => blockUser(deps, req, res))
    .delete((req, res) => unblockUser(deps, req, res))
    .all(notAllowed('POST, DELETE'));
  router
    .route('/:userId/report')
    .post(jsonBody, (req, res) => reportUser(deps, req, res))
    .all(notAllowed('POST'));

  router.use(onBodyError);
  return router;
}

async function getSettings(deps: CompanionRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const optIn = await deps.companions.getOptIn(caller.session.userId);
  res.status(200).json({ optIn });
}

async function putSettings(deps: CompanionRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['optIn'], errors);
  if (typeof body.optIn !== 'boolean') {
    errors.push({
      parameter: 'optIn',
      detail: body.optIn === undefined ? 'This field is required.' : 'Use true or false.',
    });
  }
  if (errors.length > 0 || typeof body.optIn !== 'boolean') {
    sendInvalidBody(res, errors);
    return;
  }

  const optIn = await deps.companions.setOptIn(caller.session.userId, body.optIn, deps.now());
  res.status(200).json({ optIn });
}

async function listCompanions(
  deps: CompanionRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;

  const account = await deps.accounts.findById(caller.session.userId);
  if (account === null) {
    sendProblem(res, 'unauthenticated', 'The account of this session no longer exists.');
    return;
  }

  const candidates = await deps.companions.listOptedInFor(caller.session.userId);
  const scored = await scoreCompanions(account.interests, candidates, {
    modelClient: deps.modelClient,
    ...(deps.telemetry === undefined ? {} : { telemetry: deps.telemetry }),
  });

  res.status(200).json({
    items: scored.map((item) => ({
      userId: item.userId,
      displayName: item.displayName,
      interests: [...item.interests],
      matchScore: item.matchScore,
      matchReason: item.matchReason,
      matchSource: item.matchSource,
    })),
  });
}

async function listBlocks(deps: CompanionRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const blocks = await deps.companions.listBlocks(caller.session.userId);
  res.status(200).json({
    items: blocks.map((block) => ({
      userId: block.userId,
      displayName: block.displayName,
      createdAt: cityInstant(block.createdAt),
    })),
  });
}

async function blockUser(deps: CompanionRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const targetId = pathParam(req, 'userId');
  if (!validateTargetUserId(targetId, caller.session.userId, 'block', res)) return;

  const target = await deps.accounts.findById(targetId);
  if (target === null) {
    sendProblem(res, 'not-found', 'There is no user with this id.');
    return;
  }

  await deps.companions.block(caller.session.userId, targetId, deps.now());
  deps.telemetry?.log('info', 'companion.blocked', 'A user blocked a travel companion.', {
    attrs: { targetUserId: targetId },
  });
  res.status(204).end();
}

async function unblockUser(deps: CompanionRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const targetId = pathParam(req, 'userId');
  if (!ID_PATTERN.test(targetId)) {
    sendProblem(res, 'validation', 'One path parameter is invalid.', [
      { parameter: 'userId', detail: 'Use a valid user id.' },
    ]);
    return;
  }
  await deps.companions.unblock(caller.session.userId, targetId);
  res.status(204).end();
}

async function reportUser(deps: CompanionRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const targetId = pathParam(req, 'userId');
  if (!validateTargetUserId(targetId, caller.session.userId, 'report', res)) return;

  const target = await deps.accounts.findById(targetId);
  if (target === null) {
    sendProblem(res, 'not-found', 'There is no user with this id.');
    return;
  }

  const body = readObjectBody(req, res);
  if (body === null) return;
  const errors: ParameterError[] = [];
  unknownFields(body, ['reason', 'note'], errors);
  const reason = readReason(body, errors);
  const note = readNote(body, errors);
  if (errors.length > 0 || reason === null || note === undefined) {
    sendInvalidBody(res, errors);
    return;
  }

  const report = await deps.companions.createReport({
    id: (deps.newId ?? randomUUID)(),
    reporterId: caller.session.userId,
    reportedId: targetId,
    reason,
    note,
    createdAt: deps.now(),
  });

  // Never log note, displayName, or email.
  deps.telemetry?.log('info', 'companion.reported', 'A user reported a travel companion.', {
    attrs: { reportId: report.id, reason: report.reason },
  });
  res.status(201).json(companionReportView(report));
}

export function companionReportView(report: CompanionReportRecord) {
  return {
    id: report.id,
    reporterId: report.reporterId,
    reportedId: report.reportedId,
    reason: report.reason,
    note: report.note,
    createdAt: cityInstant(report.createdAt),
  };
}

function validateTargetUserId(
  targetId: string,
  callerId: string,
  action: 'block' | 'report',
  res: Response,
): boolean {
  if (!ID_PATTERN.test(targetId)) {
    sendProblem(res, 'validation', 'One path parameter is invalid.', [
      { parameter: 'userId', detail: 'Use a valid user id.' },
    ]);
    return false;
  }
  if (targetId === callerId) {
    sendProblem(res, 'validation', 'One path parameter is invalid.', [
      { parameter: 'userId', detail: `You cannot ${action} yourself.` },
    ]);
    return false;
  }
  return true;
}

function readReason(
  body: Record<string, unknown>,
  errors: ParameterError[],
): CompanionReportReason | null {
  const reason = requiredString(body, 'reason', errors);
  if (reason === null) return null;
  if (!(COMPANION_REPORT_REASONS as readonly string[]).includes(reason)) {
    errors.push({
      parameter: 'reason',
      detail: `Use one of: ${COMPANION_REPORT_REASONS.join(', ')}.`,
    });
    return null;
  }
  return reason as CompanionReportReason;
}

function readNote(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  if (!('note' in body) || body.note === undefined || body.note === null) return null;
  if (typeof body.note !== 'string') {
    errors.push({ parameter: 'note', detail: 'Use a string.' });
    return undefined;
  }
  const trimmed = body.note.trim();
  if (trimmed === '' || characters(trimmed) > MAX_NOTE) {
    errors.push({
      parameter: 'note',
      detail: `Use 1 to ${String(MAX_NOTE)} characters, not only spaces.`,
    });
    return undefined;
  }
  if (/\p{Surrogate}/u.test(trimmed) || trimmed.includes('\0')) {
    errors.push({
      parameter: 'note',
      detail: 'Use valid Unicode text without NUL characters.',
    });
    return undefined;
  }
  return trimmed;
}
