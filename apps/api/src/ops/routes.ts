import express, { type Request, type Response, type Router } from 'express';
import type { SessionStore } from '../auth/sessions.js';
import { sendProblem } from '../http/problem.js';
import { noStore, notAllowed, pathParam, requireCaller } from '../http/routing.js';
import { computeDashboard } from './metrics.js';
import type { CompanionRepository } from '../companions/repository.js';
import { companionReportView } from '../companions/routes.js';
import type { ReportRepository } from '../reports/repository.js';
import { reportView } from '../reports/routes.js';
import type { OpsStore } from './store.js';
import { PLAN_LATENCY_SLO } from './telemetry.js';

export interface OpsRouteDeps {
  store: OpsStore;
  reports: ReportRepository;
  companions?: CompanionRepository;
  sessions: SessionStore;
  capUsd: number | null;
  now: () => Date;
}

const MAX_HOURS = 24 * 30;
const MAX_LOG_LINES = 1000;

/** The read-only ops pages of docs/contract/ops.md. Only an admin account reads them. */
export function opsRouter(deps: OpsRouteDeps): Router {
  const router = express.Router();
  router.use(noStore);
  router.use(async (req, res, next) => {
    const caller = await requireCaller(req, res, deps.sessions, deps.now());
    if (caller === null) return;
    if (caller.session.role !== 'admin') {
      sendProblem(res, 'forbidden', 'Only an admin account reads the ops pages.');
      return;
    }
    next();
  });

  router
    .route('/dashboard')
    .get((req, res) => dashboard(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/runs')
    .get((req, res) => runs(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/plans/:planId/trace')
    .get((req, res) => trace(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/logs')
    .get((req, res) => logs(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/reports')
    .get((req, res) => reports(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/companion-reports')
    .get((req, res) => companionReports(deps, req, res))
    .all(notAllowed('GET'));
  router
    .route('/alerts')
    .get((req, res) => alerts(deps, res))
    .all(notAllowed('GET'));
  return router;
}

function query(req: Request): URLSearchParams {
  return new URL(req.originalUrl, 'http://localhost').searchParams;
}

/** `hours`: an integer from 1 to 720. Default 24. Null after a 400 response. */
function readHours(req: Request, res: Response): number | null {
  const raw = query(req).get('hours');
  if (raw === null) return 24;
  const hours = /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
    sendProblem(res, 'validation', 'One query parameter is invalid.', [
      { parameter: 'hours', detail: `Use a whole number of hours from 1 to ${String(MAX_HOURS)}.` },
    ]);
    return null;
  }
  return hours;
}

/** docs/contract/reports.md, section 5. */
async function reports(deps: OpsRouteDeps, req: Request, res: Response): Promise<void> {
  const raw = query(req).get('limit');
  const limit = raw === null ? 50 : /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    sendProblem(res, 'validation', 'One query parameter is invalid.', [
      { parameter: 'limit', detail: 'Use a whole number from 1 to 200.' },
    ]);
    return;
  }
  const items = await deps.reports.listRecent(limit);
  res.json({ items: items.map(reportView) });
}

/** docs/contract/companions.md, section 6. */
async function companionReports(deps: OpsRouteDeps, req: Request, res: Response): Promise<void> {
  const raw = query(req).get('limit');
  const limit = raw === null ? 50 : /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    sendProblem(res, 'validation', 'One query parameter is invalid.', [
      { parameter: 'limit', detail: 'Use a whole number from 1 to 200.' },
    ]);
    return;
  }
  const items = (await deps.companions?.listRecentReports(limit)) ?? [];
  res.json({ items: items.map(companionReportView) });
}

async function dashboard(deps: OpsRouteDeps, req: Request, res: Response): Promise<void> {
  const hours = readHours(req, res);
  if (hours === null) return;
  const now = deps.now();
  const [windowRuns, totalCostUsd] = await Promise.all([
    deps.store.runsSince(new Date(now.getTime() - hours * 3_600_000)),
    deps.store.totalCostUsd(),
  ]);
  res.json(computeDashboard({ runs: windowRuns, now, hours, totalCostUsd, capUsd: deps.capUsd }));
}

async function runs(deps: OpsRouteDeps, req: Request, res: Response): Promise<void> {
  const hours = readHours(req, res);
  if (hours === null) return;
  const now = deps.now();
  const found = await deps.store.runsSince(new Date(now.getTime() - hours * 3_600_000));
  res.json({
    runs: found
      .reverse()
      .slice(0, 200)
      .map(({ steps, ...summary }) => ({ ...summary, steps: steps.length })),
  });
}

async function trace(deps: OpsRouteDeps, req: Request, res: Response): Promise<void> {
  const planId = pathParam(req, 'planId');
  const planRuns = await deps.store.runsOfPlan(planId);
  if (planRuns.length === 0) {
    sendProblem(res, 'not-found', 'No run of this plan is in the trace store.');
    return;
  }
  res.json({ planId, runs: planRuns });
}

async function logs(deps: OpsRouteDeps, req: Request, res: Response): Promise<void> {
  const id = query(req).get('id')?.trim() ?? '';
  if (id === '' || id.length > 200) {
    sendProblem(res, 'validation', 'One query parameter is invalid.', [
      { parameter: 'id', detail: 'Give a plan id or a run id, at most 200 characters.' },
    ]);
    return;
  }
  res.json({ id, lines: await deps.store.logsFor(id, MAX_LOG_LINES) });
}

async function alerts(deps: OpsRouteDeps, res: Response): Promise<void> {
  res.json({
    slo: {
      rule: PLAN_LATENCY_SLO.rule,
      target: PLAN_LATENCY_SLO.target,
      thresholdMs: PLAN_LATENCY_SLO.thresholdMs,
      windowMinutes: PLAN_LATENCY_SLO.windowMs / 60_000,
      minRuns: PLAN_LATENCY_SLO.minRuns,
    },
    alerts: await deps.store.alerts(100),
  });
}
