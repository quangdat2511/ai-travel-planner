import { isGoodRun, PLAN_LATENCY_SLO } from './telemetry.js';
import type { RunRecord } from './trace.js';

const HOUR_MS = 3_600_000;
/** Asia/Ho_Chi_Minh has no daylight saving time: the offset is always +07:00. */
const CITY_OFFSET_MS = 7 * HOUR_MS;

export interface Dashboard {
  window: { from: string; to: string; hours: number };
  /** Plans started (the first agent phase) in each hour of the window, city time. */
  plansPerHour: { hour: string; plans: number }[];
  /** Agent time of a plan: its two phases together. Only plans that reached a schedule. */
  planTimeMs: { count: number; p50: number | null; p90: number | null };
  /** Each agent request on its own, as the user waits for it. */
  requestTimeMs: { count: number; p50: number | null; p90: number | null };
  toolCalls: { total: number; correctStructure: number; share: number | null };
  repairRounds: { total: number; runsWithRepair: number; agentRuns: number };
  violationsBlocked: { byAgent: number; atSave: number };
  limitStops: { toolCalls: number; timeout: number; repairRounds: number };
  modelErrors: { total: number; timeouts: number; byCode: Record<string, number> };
  spend: {
    windowUsd: number;
    totalUsd: number;
    capUsd: number | null;
    shareOfCap: number | null;
    /** Mean cost of a plan with both phases in the window. */
    perPlanUsd: number | null;
  };
  slo: {
    rule: string;
    target: number;
    thresholdMs: number;
    windowMinutes: number;
    lastHour: { good: number; total: number; ratio: number | null };
  };
  saves: { agent: number; manual: number; rejected: number };
}

export interface DashboardInput {
  runs: readonly RunRecord[];
  now: Date;
  hours: number;
  totalCostUsd: number;
  capUsd: number | null;
}

export function computeDashboard(input: DashboardInput): Dashboard {
  const { now, hours } = input;
  const from = new Date(now.getTime() - hours * HOUR_MS);
  const runs = input.runs.filter((run) => Date.parse(run.startedAt) >= from.getTime());
  const agentRuns = runs.filter((run) => run.phase !== 'save');
  const saves = runs.filter((run) => run.phase === 'save');

  const plansPerHour = hourBuckets(from, now).map((hour) => ({ hour: hour.label, plans: 0 }));
  for (const run of agentRuns) {
    if (run.phase !== 'propose_places') continue;
    const index = Math.floor((Date.parse(run.startedAt) - startOfHour(from)) / HOUR_MS);
    const bucket = plansPerHour[index];
    if (bucket !== undefined) bucket.plans += 1;
  }

  const byPlan = new Map<string, RunRecord[]>();
  for (const run of agentRuns) byPlan.set(run.planId, [...(byPlan.get(run.planId) ?? []), run]);
  const planTimes: number[] = [];
  const planCosts: number[] = [];
  for (const planRuns of byPlan.values()) {
    const propose = planRuns.find((r) => r.phase === 'propose_places' && r.outcome !== 'error');
    const build = planRuns.find((r) => r.phase === 'build_schedule' && r.outcome !== 'error');
    if (propose === undefined || build === undefined) continue;
    planTimes.push(propose.durationMs + build.durationMs);
    planCosts.push(planRuns.reduce((sum, r) => sum + r.costUsd, 0));
  }

  const toolTotal = sum(agentRuns, (r) => r.toolCalls);
  const toolOk = sum(agentRuns, (r) => r.toolCallsOk);
  const modelSteps = agentRuns.flatMap((run) => run.steps.filter((s) => s.kind === 'model'));
  const failedCalls = modelSteps.filter((step) => !step.ok);
  const byCode: Record<string, number> = {};
  for (const step of failedCalls) {
    const code = step.detail.errorCode ?? 'unknown';
    byCode[code] = (byCode[code] ?? 0) + 1;
  }
  const windowUsd = sum(runs, (r) => r.costUsd);
  const lastHour = agentRuns.filter(
    (run) => Date.parse(run.startedAt) >= now.getTime() - PLAN_LATENCY_SLO.windowMs,
  );
  const good = lastHour.filter(isGoodRun).length;

  return {
    window: { from: from.toISOString(), to: now.toISOString(), hours },
    plansPerHour,
    planTimeMs: percentiles(planTimes),
    requestTimeMs: percentiles(agentRuns.map((run) => run.durationMs)),
    toolCalls: { total: toolTotal, correctStructure: toolOk, share: ratio(toolOk, toolTotal) },
    repairRounds: {
      total: sum(agentRuns, (r) => r.repairRounds),
      runsWithRepair: agentRuns.filter((r) => r.repairRounds > 0).length,
      agentRuns: agentRuns.length,
    },
    violationsBlocked: {
      byAgent: sum(agentRuns, (r) => r.blockedViolations),
      atSave: sum(saves, (r) => r.blockedViolations),
    },
    limitStops: {
      toolCalls: agentRuns.filter((r) => r.limitReached === 'tool_calls').length,
      timeout: agentRuns.filter((r) => r.limitReached === 'timeout').length,
      repairRounds: agentRuns.filter((r) => r.limitReached === 'repair_rounds').length,
    },
    modelErrors: {
      total: failedCalls.length,
      timeouts: failedCalls.filter((step) => step.detail.errorCode === 'timeout').length,
      byCode,
    },
    spend: {
      windowUsd,
      totalUsd: input.totalCostUsd,
      capUsd: input.capUsd,
      shareOfCap: input.capUsd === null ? null : input.totalCostUsd / input.capUsd,
      perPlanUsd: planCosts.length === 0 ? null : sum(planCosts, (c) => c) / planCosts.length,
    },
    slo: {
      rule: PLAN_LATENCY_SLO.rule,
      target: PLAN_LATENCY_SLO.target,
      thresholdMs: PLAN_LATENCY_SLO.thresholdMs,
      windowMinutes: PLAN_LATENCY_SLO.windowMs / 60_000,
      lastHour: { good, total: lastHour.length, ratio: ratio(good, lastHour.length) },
    },
    saves: {
      agent: saves.filter((r) => r.outcome === 'ok' && r.mode === 'agent').length,
      manual: saves.filter((r) => r.outcome === 'ok' && r.mode === 'manual').length,
      rejected: saves.filter((r) => r.outcome !== 'ok').length,
    },
  };
}

/** The nearest-rank percentile: the smallest value that at least p% of the values do not pass. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

function percentiles(values: readonly number[]) {
  return { count: values.length, p50: percentile(values, 50), p90: percentile(values, 90) };
}

function sum<T>(items: readonly T[], of: (item: T) => number): number {
  return items.reduce((total, item) => total + of(item), 0);
}

function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

function startOfHour(date: Date): number {
  return Math.floor(date.getTime() / HOUR_MS) * HOUR_MS;
}

function hourBuckets(from: Date, to: Date): { label: string }[] {
  const buckets: { label: string }[] = [];
  for (let t = startOfHour(from); t <= to.getTime(); t += HOUR_MS) {
    const city = new Date(t + CITY_OFFSET_MS).toISOString().slice(0, 13);
    buckets.push({ label: `${city}:00+07:00` });
  }
  return buckets;
}
