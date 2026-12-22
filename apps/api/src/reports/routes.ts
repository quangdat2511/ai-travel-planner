import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Group } from '../groups/repository.js';
import {
  characters,
  readObjectBody,
  requiredString,
  sendInvalidBody,
  unknownFields,
} from '../http/body.js';
import { type ParameterError, sendProblem } from '../http/problem.js';
import { pathParam, requireCaller } from '../http/routing.js';
import { cityInstant } from '../http/time.js';
import type { SessionStore } from '../auth/sessions.js';
import type { Telemetry } from '../ops/telemetry.js';
import type { PlanRecord, Trip } from '../plans/repository.js';
import {
  REPORT_REASONS,
  type ReportReason,
  type ReportRecord,
  type ReportRepository,
} from './repository.js';

const MAX_NOTE = 500;

export interface ReportRouteDeps {
  reports: ReportRepository;
  sessions: SessionStore;
  telemetry?: Telemetry;
  now: () => Date;
  newId?: () => string;
  /** The plan as GET /v1/plans/{planId} sees it, or null after a 404 answer. */
  findVisiblePlan: (
    userId: string,
    planId: string,
    res: Response,
  ) => Promise<{ plan: PlanRecord; trip: Trip; group: Group } | null>;
}

/** docs/contract/reports.md, section 3. */
export async function createReport(
  deps: ReportRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await deps.findVisiblePlan(caller.session.userId, pathParam(req, 'planId'), res);
  if (found === null) return;
  const schedule = found.plan.schedule;
  if (schedule === null) {
    sendProblem(res, 'invalid-plan-state', 'The plan has no schedule yet.');
    return;
  }

  const body = readObjectBody(req, res);
  if (body === null) return;
  const errors: ParameterError[] = [];
  unknownFields(body, ['dayIndex', 'stopIndex', 'reason', 'note'], errors);
  const dayIndex = readIndex(body, 'dayIndex', errors);
  const stopIndex = readIndex(body, 'stopIndex', errors);
  const reason = readReason(body, errors);
  const note = readNote(body, errors);
  const day = dayIndex === null ? undefined : schedule.days[dayIndex];
  if (dayIndex !== null && day === undefined) {
    errors.push({ parameter: 'dayIndex', detail: 'No day of the schedule has this index.' });
  }
  const stop = stopIndex === null ? undefined : day?.stops[stopIndex];
  if (day !== undefined && stopIndex !== null && stop === undefined) {
    errors.push({ parameter: 'stopIndex', detail: 'No stop of this day has this index.' });
  }
  if (
    errors.length > 0 ||
    day === undefined ||
    stop === undefined ||
    dayIndex === null ||
    stopIndex === null ||
    reason === null ||
    note === undefined
  ) {
    sendInvalidBody(res, errors);
    return;
  }

  const runId = await runOfSchedule(deps, found.plan.id);
  const report = await deps.reports.create({
    id: (deps.newId ?? randomUUID)(),
    planId: found.plan.id,
    tripId: found.plan.tripId,
    groupId: found.plan.groupId,
    reporterId: caller.session.userId,
    dayIndex,
    stopIndex,
    date: day.date,
    placeId: stop.placeId,
    arrive: stop.arrive,
    leave: stop.leave,
    reason,
    note,
    runId,
    planRevision: found.plan.revision,
    createdAt: deps.now(),
  });
  // The note is the reporter's own text: it never goes into a log line.
  deps.telemetry?.log('info', 'report.created', 'A member reported a problem on a stop.', {
    planId: report.planId,
    runId: report.runId,
    attrs: {
      reportId: report.id,
      reason: report.reason,
      placeId: report.placeId,
      dayIndex: report.dayIndex,
      stopIndex: report.stopIndex,
    },
  });
  res.status(201).json(reportView(report));
}

/** docs/contract/reports.md, section 4. */
export async function listReports(
  deps: ReportRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const caller = await requireCaller(req, res, deps.sessions, deps.now());
  if (caller === null) return;
  const found = await deps.findVisiblePlan(caller.session.userId, pathParam(req, 'planId'), res);
  if (found === null) return;
  const items = await deps.reports.listForPlan(found.plan.id);
  res.status(200).json({ items: items.map(reportView) });
}

export function reportView(report: ReportRecord) {
  return {
    id: report.id,
    planId: report.planId,
    tripId: report.tripId,
    groupId: report.groupId,
    reporterId: report.reporterId,
    dayIndex: report.dayIndex,
    stopIndex: report.stopIndex,
    date: report.date,
    placeId: report.placeId,
    arrive: report.arrive,
    leave: report.leave,
    reason: report.reason,
    note: report.note,
    runId: report.runId,
    planRevision: report.planRevision,
    createdAt: cityInstant(report.createdAt),
  };
}

/** The newest build_schedule run of the plan, else its newest save run, else null. */
async function runOfSchedule(deps: ReportRouteDeps, planId: string): Promise<string | null> {
  if (deps.telemetry === undefined) return null;
  await deps.telemetry.flush();
  const runs = await deps.telemetry.store.runsOfPlan(planId);
  const newest = (phase: string) =>
    runs
      .filter((run) => run.phase === phase)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  return (newest('build_schedule') ?? newest('save'))?.runId ?? null;
}

function readIndex(
  body: Record<string, unknown>,
  name: 'dayIndex' | 'stopIndex',
  errors: ParameterError[],
): number | null {
  const value = body[name];
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  errors.push({
    parameter: name,
    detail: value === undefined ? 'This field is required.' : 'Use an integer, 0 or more.',
  });
  return null;
}

function readReason(body: Record<string, unknown>, errors: ParameterError[]): ReportReason | null {
  const value = requiredString(body, 'reason', errors);
  if (value === null) return null;
  const reason = REPORT_REASONS.find((known) => known === value);
  if (reason === undefined) {
    errors.push({ parameter: 'reason', detail: `Use one of: ${REPORT_REASONS.join(', ')}.` });
    return null;
  }
  return reason;
}

/** `null` when absent, `undefined` when wrong (an error is pushed), else the trimmed note. */
function readNote(
  body: Record<string, unknown>,
  errors: ParameterError[],
): string | null | undefined {
  const value = body.note;
  if (value === undefined) return null;
  if (typeof value !== 'string') {
    errors.push({ parameter: 'note', detail: 'This field must be a string.' });
    return undefined;
  }
  const note = value.trim();
  if (characters(note) < 1 || characters(note) > MAX_NOTE) {
    errors.push({ parameter: 'note', detail: `Use 1 to ${String(MAX_NOTE)} characters.` });
    return undefined;
  }
  return note;
}
