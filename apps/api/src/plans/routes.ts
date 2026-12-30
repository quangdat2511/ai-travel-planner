import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { AccountRepository } from '../auth/accounts.js';
import type { SessionStore } from '../auth/sessions.js';
import type { Group, GroupRepository } from '../groups/repository.js';
import {
  characters,
  jsonBodyLater,
  objectBody,
  readObjectBody,
  requiredString,
  sendInvalidBody,
  unknownFields,
} from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { noStore, notAllowed, pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import { ID_PATTERN } from '../places/catalog.js';
import { MAX_DURATION_MS, newAgentUsage, type PlanAgent } from './agent.js';
import type { PlanCatalog } from './catalog.js';
import { computeCost } from './cost.js';
import { forecastWindow, type Forecast } from './forecast.js';
import type { DailyPlanLimiter } from './rate-limit.js';
import type { Telemetry } from '../ops/telemetry.js';
import {
  isPlanIdempotencyConflictError,
  type CreatePlanInput,
  type PlanMode,
  type PlanRecord,
  type PlanRepository,
  type Trip,
  type TripRepository,
} from './repository.js';
import { MAX_DAYS, parsePlan, type Plan } from './schedule.js';
import { memberIdsOf, type SpendingLimits } from './spending.js';
import { dateOfDayNumber, dayNumberOf } from './time.js';
import { validatePlan, type Violation } from './validator.js';
import type { ReportRepository } from '../reports/repository.js';
import { createReport, listReports } from '../reports/routes.js';

export interface PlanRouteDeps {
  trips: TripRepository;
  plans: PlanRepository;
  groups: GroupRepository;
  accounts: AccountRepository;
  sessions: SessionStore;
  catalog: PlanCatalog;
  agent: PlanAgent;
  loadForecast: (now: Date) => Promise<Forecast | null>;
  planLimiter?: DailyPlanLimiter;
  telemetry?: Telemetry;
  /** Reports of a problem on a stop (docs/contract/reports.md). */
  reports: ReportRepository;
  now: () => Date;
  newId?: () => string;
}

const NO_GROUP = 'There is no group with this id that you are a member of.';
const NO_TRIP = 'There is no trip with this id that you are a member of.';
const NO_PLAN = 'There is no plan with this id.';
const isoDateSchema = z.iso.date();

/** Mounted at /v1/groups/:groupId/trips. */
export function groupTripsRouter(deps: PlanRouteDeps): Router {
  const router = express.Router({ mergeParams: true });
  router.use(noStore);
  router
    .route('/')
    .get((req, res) => listTrips(deps, req, res))
    .post(jsonBodyLater, (req, res) => createTrip(deps, req, res))
    .all(notAllowed('GET, HEAD, POST'));
  return router;
}

/** Mounted at /v1/trips. */
export function tripsRouter(deps: PlanRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router
    .route('/:tripId')
    .get((req, res) => getTrip(deps, req, res))
    .all(notAllowed('GET, HEAD'));
  router
    .route('/:tripId/plans')
    .get((req, res) => listPlans(deps, req, res))
    .post(jsonBodyLater, (req, res) => startPlan(deps, req, res))
    .all(notAllowed('GET, HEAD, POST'));
  return router;
}

/** Mounted at /v1/plans. */
export function plansRouter(deps: PlanRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router
    .route('/:planId')
    .get((req, res) => getPlan(deps, req, res))
    .put(jsonBodyLater, (req, res) => editPlan(deps, req, res))
    .all(notAllowed('GET, HEAD, PUT'));
  router
    .route('/:planId/confirm-places')
    .post(jsonBodyLater, (req, res) => confirmPlaces(deps, req, res))
    .all(notAllowed('POST'));
  router
    .route('/:planId/save')
    .post(jsonBodyLater, (req, res) => savePlan(deps, req, res))
    .all(notAllowed('POST'));
  const reportDeps = {
    ...deps,
    findVisiblePlan: (userId: string, planId: string, res: Response) =>
      visiblePlan(deps, userId, planId, res),
  };
  router
    .route('/:planId/reports')
    .get((req, res) => listReports(reportDeps, req, res))
    .post(jsonBodyLater, (req, res) => createReport(reportDeps, req, res))
    .all(notAllowed('GET, HEAD, POST'));
  return router;
}

async function createTrip(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const group = await memberGroup(deps, caller.session.userId, pathParam(req, 'groupId'), res);
  if (group === null) return;

  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['title', 'startDate', 'endDate'], errors);
  const title = readTitle(body, errors);
  const startDate = readDateField(body, 'startDate', errors);
  const endDate = readDateField(body, 'endDate', errors);

  if (startDate !== null && endDate !== null) {
    const span = dayNumberOf(endDate) - dayNumberOf(startDate) + 1;
    if (span < 1) {
      errors.push({ parameter: 'endDate', detail: 'endDate must be on or after startDate.' });
    } else if (span > MAX_DAYS) {
      errors.push({ parameter: 'endDate', detail: `A trip may span at most ${MAX_DAYS} days.` });
    }
  }

  if (errors.length > 0 || title === null || startDate === null || endDate === null) {
    sendInvalidBody(res, errors);
    return;
  }

  const trip = await deps.trips.create({
    id: (deps.newId ?? randomUUID)(),
    groupId: group.id,
    title,
    startDate,
    endDate,
    createdBy: caller.session.userId,
    createdAt: deps.now(),
  });
  res.status(201).json(tripView(trip));
}

async function listTrips(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const group = await memberGroup(deps, caller.session.userId, pathParam(req, 'groupId'), res);
  if (group === null) return;
  const trips = await deps.trips.listByGroup(group.id);
  res.json({ items: trips.map(tripView) });
}

async function getTrip(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await memberTrip(deps, caller.session.userId, pathParam(req, 'tripId'), res);
  if (found === null) return;
  res.json(tripView(found.trip));
}

async function listPlans(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await memberTrip(deps, caller.session.userId, pathParam(req, 'tripId'), res);
  if (found === null) return;
  const plans = await deps.plans.listVisibleForUser(found.trip.id, caller.session.userId);
  res.json({ items: plans.map(planView) });
}

async function startPlan(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await memberTrip(deps, caller.session.userId, pathParam(req, 'tripId'), res);
  if (found === null) return;

  const body = readOptionalObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['prompt', 'mode'], errors);
  const prompt = readOptionalPrompt(body, errors);
  const mode = readMode(body, errors);
  const idempotencyKey = readIdempotencyKey(req, errors);
  if (errors.length > 0 || prompt === undefined || mode === null) {
    sendInvalidBody(res, errors);
    return;
  }

  // An agent request keeps the hash of PA#3, so a replay without `mode` still matches.
  const requestHash = mode === 'agent' ? hashValue({ prompt }) : hashValue({ prompt, mode });
  if (idempotencyKey !== null) {
    const existing = await deps.plans.findByIdempotencyKey(
      found.trip.id,
      caller.session.userId,
      idempotencyKey,
    );
    if (existing !== null) {
      respondIdempotentPlan(res, existing, requestHash);
      return;
    }
  }

  if (mode === 'manual') {
    await startManualPlan(deps, res, {
      tripId: found.trip.id,
      groupId: found.group.id,
      createdBy: caller.session.userId,
      prompt,
      idempotencyKey,
      requestHash,
    });
    return;
  }

  if (deps.planLimiter !== undefined) {
    const quota = await deps.planLimiter.consume(caller.session.userId, deps.now());
    if (!quota.allowed) {
      sendProblem(
        res,
        'rate-limited',
        `Daily limit of ${quota.limit} new plans per account reached. Try again tomorrow.`,
      );
      return;
    }
  }

  const planId = (deps.newId ?? randomUUID)();
  // The plan starts here, not after the agent answers: `openToSaveMs` counts from this instant.
  const openedAt = deps.now();
  deps.telemetry?.log('info', 'plan.requested', 'A plan request was opened.', {
    planId,
    attrs: { mode: 'agent', tripId: found.trip.id, groupId: found.group.id },
  });
  const memberInterests = await collectMemberInterests(deps, found.group);
  const agentUsage = newAgentUsage();
  const proposal = await deps.agent.proposePlaces({
    planId,
    trip: found.trip,
    userId: caller.session.userId,
    prompt,
    memberInterests,
    catalog: deps.catalog,
    agentUsage,
  });

  await createPlanWithIdempotency(
    deps,
    res,
    {
      id: planId,
      tripId: found.trip.id,
      groupId: found.group.id,
      createdBy: caller.session.userId,
      prompt,
      idempotencyKey,
      requestHash,
      proposedPlaces: proposal.places,
      dayFrame: proposal.dayFrame,
      warnings: proposal.warnings,
      agentUsage,
      createdAt: openedAt,
    },
    () => {
      deps.telemetry?.log('info', 'plan.proposed', 'The agent proposed places.', {
        planId,
        attrs: { places: proposal.places.length, warnings: proposal.warnings.length },
      });
    },
  );
}

/** Manual mode (docs/contract/plans.md, section 5.4): no model, no daily limit, an empty draft. */
async function startManualPlan(
  deps: PlanRouteDeps,
  res: Response,
  input: {
    tripId: string;
    groupId: string;
    createdBy: string;
    prompt: string | null;
    idempotencyKey: string | null;
    requestHash: string;
  },
): Promise<void> {
  const planId = (deps.newId ?? randomUUID)();
  deps.telemetry?.log('info', 'plan.requested', 'A plan request was opened.', {
    planId,
    attrs: { mode: 'manual', tripId: input.tripId, groupId: input.groupId },
  });
  await createPlanWithIdempotency(deps, res, {
    ...input,
    id: planId,
    mode: 'manual',
    proposedPlaces: [],
    dayFrame: null,
    warnings: [],
    createdAt: deps.now(),
  });
}

function respondIdempotentPlan(res: Response, existing: PlanRecord, requestHash: string): void {
  if (existing.requestHash !== requestHash) {
    sendProblem(
      res,
      'invalid-plan-state',
      'Idempotency-Key was already used with a different request.',
    );
    return;
  }
  res.status(200).json(planView(existing));
}

async function createPlanWithIdempotency(
  deps: PlanRouteDeps,
  res: Response,
  input: CreatePlanInput,
  onCreated?: (plan: PlanRecord) => void,
): Promise<void> {
  try {
    const plan = await deps.plans.create(input);
    onCreated?.(plan);
    res.status(201).json(planView(plan));
  } catch (error) {
    if (input.idempotencyKey !== null && isPlanIdempotencyConflictError(error)) {
      const existing = await deps.plans.findByIdempotencyKey(
        input.tripId,
        input.createdBy,
        input.idempotencyKey,
      );
      if (existing !== null) {
        respondIdempotentPlan(res, existing, input.requestHash ?? '');
        return;
      }
    }
    throw error;
  }
}

async function getPlan(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await visiblePlan(deps, caller.session.userId, pathParam(req, 'planId'), res);
  if (found === null) return;
  res.json(planView(found.plan));
}

async function confirmPlaces(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await visiblePlan(deps, caller.session.userId, pathParam(req, 'planId'), res);
  if (found === null) return;

  if (found.plan.status === 'saved') {
    sendProblem(res, 'invalid-plan-state', 'This plan has already been saved.');
    return;
  }
  if (found.plan.mode === 'manual') {
    sendProblem(res, 'invalid-plan-state', 'A manual plan has no proposed places to confirm.');
    return;
  }

  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['pinnedPlaceIds', 'removedPlaceIds'], errors);
  const proposedIds = new Set(found.plan.proposedPlaces.map((p) => p.placeId));
  const pinned = readPlaceIdList(body, 'pinnedPlaceIds', proposedIds, errors);
  const removed = readPlaceIdList(body, 'removedPlaceIds', proposedIds, errors);

  if (pinned !== null && removed !== null) {
    const pinnedSet = new Set(pinned);
    for (const id of removed) {
      if (pinnedSet.has(id)) {
        errors.push({
          parameter: 'removedPlaceIds',
          detail: `Place ${id} cannot be both pinned and removed.`,
        });
      }
    }
    const removedSet = new Set(removed);
    const remaining = found.plan.proposedPlaces.filter((p) => !removedSet.has(p.placeId));
    if (remaining.length === 0) {
      errors.push({
        parameter: 'removedPlaceIds',
        detail: 'At least one proposed place must remain.',
      });
    }
  }

  if (errors.length > 0 || pinned === null || removed === null) {
    sendInvalidBody(res, errors);
    return;
  }

  if (respondToConfirmedPlan(res, found.plan, pinned, removed)) {
    return;
  }

  const now = deps.now();
  const confirmationUntil = new Date(now.getTime() + MAX_DURATION_MS);
  const reserved = await deps.plans.reserveConfirmation(found.plan.id, now, confirmationUntil);
  if (reserved === null) {
    const current = await deps.plans.findById(found.plan.id);
    if (current !== null && respondToConfirmedPlan(res, current, pinned, removed)) return;
    sendProblem(res, 'invalid-plan-state', 'Place confirmation is already in progress.');
    return;
  }

  // Older proposals and expired confirmations have no reliable record of remaining agent time.
  const agentUsage = reserved.agentUsage ?? { ...newAgentUsage(), elapsedMs: MAX_DURATION_MS };
  try {
    const removedSet = new Set(removed);
    const keptPlaceIds = reserved.proposedPlaces
      .map((p) => p.placeId)
      .filter((id) => !removedSet.has(id));
    const spending = spendingFromGroup(found.group);
    const forecast = await deps.loadForecast(now).catch(() => null);
    deps.telemetry?.log('info', 'plan.places_confirmed', 'The creator confirmed the places.', {
      planId: reserved.id,
      attrs: { pinned: pinned.length, removed: removed.length },
    });
    const built = await deps.agent.buildSchedule({
      planId: reserved.id,
      trip: found.trip,
      userId: caller.session.userId,
      prompt: reserved.prompt,
      keptPlaceIds,
      pinnedPlaceIds: pinned,
      removedPlaceIds: removed,
      spending,
      catalog: deps.catalog,
      forecast,
      agentUsage,
    });

    const costResult = computeCost(built.schedule, deps.catalog, spending);
    const updated = await deps.plans.confirmPlaces(reserved.id, {
      confirmationUntil,
      pinnedPlaceIds: pinned,
      removedPlaceIds: removed,
      schedule: built.schedule,
      cost: costResult.ok ? costResult.cost : null,
      warnings: [...new Set([...reserved.warnings, ...built.warnings])],
      updatedAt: deps.now(),
    });
    if (updated === null) {
      sendProblem(res, 'invalid-plan-state', 'Place confirmation is no longer current.');
      return;
    }
    deps.telemetry?.log('info', 'plan.draft_ready', 'The agent returned a draft schedule.', {
      planId: updated.id,
      attrs: {
        stops: built.schedule.days.reduce((n, day) => n + day.stops.length, 0),
        warnings: built.warnings.length,
      },
    });
    res.status(200).json(planView(updated));
  } catch (error) {
    await deps.plans.releaseConfirmation(reserved.id, confirmationUntil, agentUsage);
    throw error;
  }
}

function respondToConfirmedPlan(
  res: Response,
  plan: PlanRecord,
  pinned: readonly string[],
  removed: readonly string[],
): boolean {
  if (plan.status === 'proposed') return false;
  if (plan.status === 'saved') {
    sendProblem(res, 'invalid-plan-state', 'This plan has already been saved.');
  } else if (sameIdSet(plan.pinnedPlaceIds, pinned) && sameIdSet(plan.removedPlaceIds, removed)) {
    res.status(200).json(planView(plan));
  } else {
    sendProblem(
      res,
      'invalid-plan-state',
      'Places have already been confirmed with a different selection.',
    );
  }
  return true;
}

async function editPlan(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await visiblePlan(deps, caller.session.userId, pathParam(req, 'planId'), res);
  if (found === null) return;

  if (found.plan.status === 'proposed') {
    sendProblem(res, 'invalid-plan-state', 'Confirm proposed places before editing the schedule.');
    return;
  }

  const body = readObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['schedule', 'revision'], errors);
  const schedule = readScheduleField(body, true, errors);
  const revision = readRevision(body, errors);
  if (schedule !== null) {
    checkScheduleDatesInTrip(schedule, found.trip, errors);
  }
  if (errors.length > 0 || schedule === null || revision === null) {
    sendInvalidBody(res, errors);
    return;
  }

  if (found.plan.status === 'saved') {
    await editSavedPlan(deps, res, found, schedule, revision, caller.session.userId);
    return;
  }

  if (revision !== undefined && revision !== found.plan.revision) {
    sendEditConflict(deps, res, found.plan, revision);
    return;
  }
  const spending = spendingFromGroup(found.group);
  const costResult = computeCost(schedule, deps.catalog, spending);
  const updated = await deps.plans.editDraft(found.plan.id, {
    schedule,
    cost: costResult.ok ? costResult.cost : null,
    updatedAt: deps.now(),
    ...(revision === undefined ? {} : { expectedRevision: revision }),
  });
  if (updated === null) {
    const current = await deps.plans.findById(found.plan.id);
    if (revision !== undefined && current?.status === 'draft') {
      sendEditConflict(deps, res, current, revision);
      return;
    }
    sendProblem(res, 'invalid-plan-state', 'Saved plans need the revision that you edited.');
    return;
  }
  deps.telemetry?.log('info', 'plan.edited', 'The creator edited the draft.', {
    planId: updated.id,
    attrs: {
      mode: updated.mode,
      revision: updated.revision,
      stops: schedule.days.reduce((n, day) => n + day.stops.length, 0),
    },
  });
  res.status(200).json(planView(updated));
}

/** Editing together (docs/contract/plans.md, section 5.8): any member edits the saved schedule. */
async function editSavedPlan(
  deps: PlanRouteDeps,
  res: Response,
  found: { plan: PlanRecord; group: Group },
  schedule: Plan,
  revision: number | undefined,
  callerId: string,
): Promise<void> {
  if (revision === undefined) {
    sendProblem(res, 'invalid-plan-state', 'Saved plans need the revision that you edited.');
    return;
  }
  if (revision !== found.plan.revision) {
    sendEditConflict(deps, res, found.plan, revision);
    return;
  }
  const spending = await validateForGroup(deps, res, found, schedule, callerId);
  if (spending === null) return;
  const costResult = computeCost(schedule, deps.catalog, spending);
  if (!costResult.ok) {
    throw new Error('computeCost failed after validatePlan passed');
  }
  const updated = await deps.plans.editSaved(found.plan.id, {
    schedule,
    cost: costResult.cost,
    updatedAt: deps.now(),
    updatedBy: callerId,
    expectedRevision: revision,
  });
  if (updated === null) {
    const current = await deps.plans.findById(found.plan.id);
    if (current === null) {
      sendProblem(res, 'plan-not-found', NO_PLAN);
      return;
    }
    sendEditConflict(deps, res, current, revision);
    return;
  }
  deps.telemetry?.log('info', 'plan.group_edited', 'A member edited the saved schedule.', {
    planId: updated.id,
    attrs: {
      mode: updated.mode,
      revision: updated.revision,
      stops: schedule.days.reduce((n, day) => n + day.stops.length, 0),
    },
  });
  res.status(200).json(planView(updated));
}

function sendEditConflict(
  deps: PlanRouteDeps,
  res: Response,
  current: PlanRecord,
  sentRevision: number,
): void {
  deps.telemetry?.log('info', 'plan.edit_conflict', 'An edit from an old revision was refused.', {
    planId: current.id,
    attrs: { sentRevision, currentRevision: current.revision },
  });
  sendProblem(
    res,
    'edit-conflict',
    `The schedule changed after revision ${String(sentRevision)}. Revision ${String(current.revision)} is the current one.`,
    undefined,
    { currentPlan: planView(current) },
  );
}

/**
 * Runs V1-V5 with the group's current caps, as Save does. Sends 404 or 422 and returns null when
 * the schedule cannot be shared. `onValidated` sees the result before any answer is sent.
 */
async function validateForGroup(
  deps: PlanRouteDeps,
  res: Response,
  found: { plan: PlanRecord; group: Group },
  schedule: Plan,
  callerId: string,
  onValidated?: (now: Date, startedAt: Date, violations: readonly Violation[]) => void,
): Promise<SpendingLimits | null> {
  const now = deps.now();
  const { firstDay, lastDay } = forecastWindow(now);
  const dayBefore = dateOfDayNumber(dayNumberOf(firstDay) - 1);
  const needsForecast = schedule.days.some(({ date, stops }) =>
    stops.some(
      ({ placeId, arrive, leave }) =>
        date <= lastDay &&
        (date >= firstDay || (date === dayBefore && leave <= arrive && leave !== '00:00')) &&
        deps.catalog.place(placeId)?.setting === 'outdoor',
    ),
  );
  const forecast = needsForecast
    ? await deps.loadForecast(now).catch((error: unknown) => {
        deps.telemetry?.log(
          'warn',
          'plan.forecast_unavailable',
          'Weather forecast could not be loaded for plan validation; proceeding without rain check.',
          {
            planId: found.plan.id,
            attrs: {
              error: error instanceof Error ? error.message : String(error),
            },
          },
        );
        return null;
      })
    : null;
  const group = needsForecast ? await deps.groups.find(found.group.id) : found.group;
  if (group?.members.some((member) => member.userId === callerId) !== true) {
    sendProblem(res, 'plan-not-found', NO_PLAN);
    return null;
  }
  const spending = spendingFromGroup(group);
  const validationStartedAt = deps.now();
  const validation = validatePlan(schedule, { catalog: deps.catalog, spending, forecast });
  onValidated?.(now, validationStartedAt, validation.violations);
  if (!validation.ok) {
    sendProblem(
      res,
      'plan-invalid',
      `The schedule breaks ${validation.violations.length} rule(s).`,
      validation.violations.map((v) => ({
        parameter: v.path,
        detail: `${v.rule}: ${v.message}`,
      })),
    );
    return null;
  }
  return spending;
}

async function savePlan(deps: PlanRouteDeps, req: Request, res: Response): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await visiblePlan(deps, caller.session.userId, pathParam(req, 'planId'), res);
  if (found === null) return;

  if (found.plan.status === 'proposed') {
    sendProblem(res, 'invalid-plan-state', 'Confirm proposed places before saving.');
    return;
  }

  const body = readOptionalObjectBody(req, res);
  if (body === null) return;

  const errors: ParameterError[] = [];
  unknownFields(body, ['schedule'], errors);
  const hasSchedule = 'schedule' in body;
  const parsedSchedule = hasSchedule ? readScheduleField(body, true, errors) : found.plan.schedule;
  if (!hasSchedule && parsedSchedule === null) {
    errors.push({ parameter: 'schedule', detail: 'The draft has no schedule yet. Send one.' });
  }

  if (errors.length > 0 || parsedSchedule === null) {
    sendInvalidBody(res, errors);
    return;
  }
  const replacement = hasSchedule ? parsedSchedule : undefined;
  if (respondToSavedPlan(res, found.plan, replacement)) return;

  const dateErrors: ParameterError[] = [];
  checkScheduleDatesInTrip(parsedSchedule, found.trip, dateErrors);
  if (dateErrors.length > 0) {
    sendInvalidBody(res, dateErrors);
    return;
  }

  const spending = await validateForGroup(
    deps,
    res,
    found,
    parsedSchedule,
    caller.session.userId,
    (now, startedAt, violations) => {
      recordSave(deps, found.plan, now, startedAt, violations);
    },
  );
  if (spending === null) return;

  const costResult = computeCost(parsedSchedule, deps.catalog, spending);
  if (!costResult.ok) {
    throw new Error('computeCost failed after validatePlan passed');
  }

  const saved = await deps.plans.save(found.plan.id, {
    schedule: parsedSchedule,
    cost: costResult.cost,
    savedAt: deps.now(),
    ...(hasSchedule ? {} : { expectedSchedule: parsedSchedule }),
  });
  if (saved === null) {
    const current = await deps.plans.findById(found.plan.id);
    if (current !== null && respondToSavedPlan(res, current, replacement)) return;
    sendProblem(res, 'invalid-plan-state', 'The draft changed. Review it before saving.');
    return;
  }
  deps.telemetry?.log('info', 'plan.saved', 'The creator saved the plan for the group.', {
    planId: saved.id,
    attrs: {
      mode: saved.mode,
      openedAt: saved.createdAt.toISOString(),
      savedAt: saved.savedAt?.toISOString() ?? null,
      openToSaveMs: deps.now().getTime() - saved.createdAt.getTime(),
    },
  });
  res.status(200).json(planView(saved));
}

/** The Save as a run of the trace: the final validator run in the backend. */
function recordSave(
  deps: PlanRouteDeps,
  plan: PlanRecord,
  startedAt: Date,
  validationStartedAt: Date,
  violations: readonly { rule: string }[],
): void {
  if (deps.telemetry === undefined) return;
  const end = deps.now();
  const rules = [...new Set(violations.map((v) => v.rule))];
  deps.telemetry.recordRun({
    runId: `${plan.id}.save.${(deps.newId ?? randomUUID)().slice(0, 8)}`,
    planId: plan.id,
    phase: 'save',
    mode: plan.mode,
    startedAt: startedAt.toISOString(),
    durationMs: Math.max(0, end.getTime() - startedAt.getTime()),
    model: null,
    outcome: violations.length === 0 ? 'ok' : 'error',
    errorCode: violations.length === 0 ? null : 'plan-invalid',
    limitReached: null,
    toolCalls: 0,
    toolCallsOk: 0,
    repairRounds: 0,
    blockedViolations: violations.length,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    steps: [
      {
        kind: 'validator',
        name: 'validate_plan',
        startedAt: validationStartedAt.toISOString(),
        durationMs: Math.max(0, end.getTime() - validationStartedAt.getTime()),
        ok: violations.length === 0,
        detail: { violations: violations.length, rules },
      },
    ],
  });
}

function respondToSavedPlan(
  res: Response,
  plan: PlanRecord,
  replacement: Plan | undefined,
): boolean {
  if (plan.status !== 'saved') return false;
  if (replacement !== undefined && !isDeepStrictEqual(replacement, plan.schedule)) {
    sendProblem(res, 'invalid-plan-state', 'This plan is already saved with a different schedule.');
  } else {
    res.status(200).json(planView(plan));
  }
  return true;
}

async function memberGroup(
  deps: PlanRouteDeps,
  userId: string,
  groupId: string,
  res: Response,
): Promise<Group | null> {
  const group = await deps.groups.find(groupId);
  if (group?.members.some((m) => m.userId === userId) !== true) {
    sendProblem(res, 'group-not-found', NO_GROUP);
    return null;
  }
  return group;
}

async function memberTrip(
  deps: PlanRouteDeps,
  userId: string,
  tripId: string,
  res: Response,
): Promise<{ trip: Trip; group: Group } | null> {
  const trip = await deps.trips.findById(tripId);
  if (trip === null) {
    sendProblem(res, 'trip-not-found', NO_TRIP);
    return null;
  }
  const group = await deps.groups.find(trip.groupId);
  if (group?.members.some((m) => m.userId === userId) !== true) {
    sendProblem(res, 'trip-not-found', NO_TRIP);
    return null;
  }
  return { trip, group };
}

async function visiblePlan(
  deps: PlanRouteDeps,
  userId: string,
  planId: string,
  res: Response,
): Promise<{ plan: PlanRecord; trip: Trip; group: Group } | null> {
  const plan = await deps.plans.findById(planId);
  if (plan === null) {
    sendProblem(res, 'plan-not-found', NO_PLAN);
    return null;
  }
  const group = await deps.groups.find(plan.groupId);
  if (group?.members.some((m) => m.userId === userId) !== true) {
    sendProblem(res, 'plan-not-found', NO_PLAN);
    return null;
  }
  // Drafts and proposed plans are strictly private to their creator before Save.
  if (plan.status !== 'saved' && plan.createdBy !== userId) {
    sendProblem(res, 'plan-not-found', NO_PLAN);
    return null;
  }
  const trip = await deps.trips.findById(plan.tripId);
  if (trip === null) {
    sendProblem(res, 'plan-not-found', NO_PLAN);
    return null;
  }
  return { plan, trip, group };
}

function readOptionalObjectBody(req: Request, res: Response): Record<string, unknown> | null {
  if (req.body === undefined && res.locals.bodyError === undefined) {
    return {};
  }
  return readObjectBody(req, res);
}

function readTitle(body: Record<string, unknown>, errors: ParameterError[]): string | null {
  const raw = requiredString(body, 'title', errors);
  if (raw === null) return null;
  const trimmed = raw.trim();
  const len = characters(trimmed);
  if (len < 1 || len > 100) {
    errors.push({ parameter: 'title', detail: 'Title must have 1 to 100 characters.' });
    return null;
  }
  return trimmed;
}

function readDateField(
  body: Record<string, unknown>,
  field: string,
  errors: ParameterError[],
): string | null {
  const raw = requiredString(body, field, errors);
  if (raw === null) return null;
  if (!isoDateSchema.safeParse(raw).success) {
    errors.push({ parameter: field, detail: `${field} must be a valid YYYY-MM-DD date.` });
    return null;
  }
  return raw;
}

/** `undefined` when absent, `null` when wrong (an error is pushed), else the revision. */
function readRevision(
  body: Record<string, unknown>,
  errors: ParameterError[],
): number | undefined | null {
  const value = body.revision;
  if (value === undefined) return undefined;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value;
  errors.push({ parameter: 'revision', detail: 'Use an integer, 1 or more.' });
  return null;
}

function readMode(body: Record<string, unknown>, errors: ParameterError[]): PlanMode | null {
  const value = body.mode;
  if (value === undefined || value === 'agent') return 'agent';
  if (value === 'manual') return 'manual';
  errors.push({ parameter: 'mode', detail: 'Use "agent" or "manual".' });
  return null;
}

function readOptionalPrompt(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  if (!('prompt' in body) || body.prompt === null) return null;
  const raw = body.prompt;
  if (typeof raw !== 'string') {
    errors.push({ parameter: 'prompt', detail: 'prompt must be a string.' });
    return undefined;
  }
  const trimmed = raw.trim();
  const len = characters(trimmed);
  if (len < 1 || len > 1000) {
    errors.push({ parameter: 'prompt', detail: 'prompt must have 1 to 1000 characters.' });
    return undefined;
  }
  return trimmed;
}

function readIdempotencyKey(req: Request, errors: ParameterError[]): string | null {
  const raw = req.get('Idempotency-Key');
  if (raw === undefined) return null;
  if (!/^[\x21-\x7e]{1,128}$/.test(raw)) {
    errors.push({
      parameter: 'Idempotency-Key',
      detail: 'Idempotency-Key must be 1 to 128 visible ASCII characters.',
    });
    return null;
  }
  return raw;
}

function readPlaceIdList(
  body: Record<string, unknown>,
  field: string,
  allowedIds: ReadonlySet<string>,
  errors: ParameterError[],
): string[] | null {
  if (!(field in body)) return [];
  const raw = body[field];
  if (!Array.isArray(raw)) {
    errors.push({ parameter: field, detail: `${field} must be an array of place ids.` });
    return null;
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !ID_PATTERN.test(item)) {
      errors.push({ parameter: field, detail: `${field} must contain valid place ids.` });
      return null;
    }
    if (!allowedIds.has(item)) {
      errors.push({ parameter: field, detail: `Place ${item} is not in proposedPlaces.` });
      return null;
    }
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function readScheduleField(
  body: Record<string, unknown>,
  required: boolean,
  errors: ParameterError[],
): Plan | null {
  const raw = body.schedule;
  if (raw === undefined) {
    if (required) {
      errors.push({ parameter: 'schedule', detail: 'This field is required.' });
    }
    return null;
  }
  if (objectBody(raw) === null) {
    errors.push({ parameter: 'schedule', detail: 'schedule must be an object.' });
    return null;
  }
  const parsed = parsePlan(raw);
  if (!parsed.ok) {
    for (const issue of parsed.issues) {
      errors.push({ parameter: `schedule.${issue.path}`, detail: issue.message });
    }
    return null;
  }
  return parsed.plan;
}

function checkScheduleDatesInTrip(schedule: Plan, trip: Trip, errors: ParameterError[]): void {
  schedule.days.forEach((day, dayIndex) => {
    if (day.date < trip.startDate || day.date > trip.endDate) {
      errors.push({
        parameter: `schedule.days[${dayIndex}].date`,
        detail: `Date ${day.date} must be within the trip range (${trip.startDate} to ${trip.endDate}).`,
      });
    }
  });
}

function spendingFromGroup(group: Group): SpendingLimits {
  const capsVnd: Record<string, number | null> = {};
  for (const member of group.members) {
    capsVnd[member.userId] = member.spendingCapVnd;
  }
  // Ensure deterministic key order matching spending.ts.
  const ordered: Record<string, number | null> = {};
  const temp: SpendingLimits = { kind: 'group', totalVnd: group.budgetVnd, capsVnd };
  for (const id of memberIdsOf(temp)) {
    ordered[id] = capsVnd[id] ?? null;
  }
  return { kind: 'group', totalVnd: group.budgetVnd, capsVnd: ordered };
}

async function collectMemberInterests(deps: PlanRouteDeps, group: Group): Promise<string[]> {
  const interests = new Set<string>();
  for (const member of group.members) {
    const account = await deps.accounts.findById(member.userId);
    if (account !== null) {
      for (const interest of account.interests) interests.add(interest);
    }
  }
  return [...interests];
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

function hashValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function tripView(trip: Trip) {
  return {
    id: trip.id,
    groupId: trip.groupId,
    title: trip.title,
    startDate: trip.startDate,
    endDate: trip.endDate,
    createdBy: trip.createdBy,
    createdAt: cityInstant(trip.createdAt),
  };
}

function planView(plan: PlanRecord) {
  return {
    id: plan.id,
    tripId: plan.tripId,
    groupId: plan.groupId,
    createdBy: plan.createdBy,
    status: plan.status,
    mode: plan.mode,
    revision: plan.revision,
    updatedBy: plan.updatedBy,
    prompt: plan.prompt,
    proposedPlaces: plan.proposedPlaces,
    dayFrame: plan.dayFrame,
    pinnedPlaceIds: plan.pinnedPlaceIds,
    removedPlaceIds: plan.removedPlaceIds,
    schedule: plan.schedule,
    cost: plan.cost,
    warnings: plan.warnings,
    createdAt: cityInstant(plan.createdAt),
    updatedAt: cityInstant(plan.updatedAt),
    savedAt: plan.savedAt === null ? null : cityInstant(plan.savedAt),
  };
}
