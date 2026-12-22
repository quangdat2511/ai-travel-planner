import { apiRequest } from './client.js';

// The read-only ops endpoints of docs/contract/ops.md. Only an admin account reads them.

export interface OpsLogLine {
  time: string;
  level: 'info' | 'warn' | 'error';
  service: string;
  event: string;
  planId: string | null;
  runId: string | null;
  message: string;
  attrs: Record<string, unknown>;
}

export interface OpsTraceStep {
  kind: 'model' | 'tool' | 'repair' | 'validator';
  name: string;
  startedAt: string;
  durationMs: number;
  ok: boolean;
  detail: {
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    costSource?: 'provider' | 'price-table';
    errorCode?: string;
    summary?: string;
    round?: number;
    violations?: number;
    rules?: string[];
  };
}

export interface OpsRun {
  runId: string;
  planId: string;
  phase: 'propose_places' | 'build_schedule' | 'save';
  mode: 'agent' | 'manual';
  startedAt: string;
  durationMs: number;
  model: string | null;
  outcome: 'ok' | 'limit' | 'error';
  errorCode: string | null;
  limitReached: 'tool_calls' | 'timeout' | 'repair_rounds' | null;
  toolCalls: number;
  toolCallsOk: number;
  repairRounds: number;
  blockedViolations: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface OpsTracedRun extends OpsRun {
  steps: OpsTraceStep[];
}

export interface OpsRunSummary extends OpsRun {
  steps: number;
}

interface Percentiles {
  count: number;
  p50: number | null;
  p90: number | null;
}

export interface OpsDashboard {
  window: { from: string; to: string; hours: number };
  plansPerHour: { hour: string; plans: number }[];
  planTimeMs: Percentiles;
  requestTimeMs: Percentiles;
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

export interface OpsAlert {
  id: string;
  rule: string;
  firedAt: string;
  resolvedAt: string | null;
  observed: number;
  threshold: number;
  windowRuns: number;
  notified: boolean;
  message: string;
}

export interface OpsAlerts {
  slo: {
    rule: string;
    target: number;
    thresholdMs: number;
    windowMinutes: number;
    minRuns: number;
  };
  alerts: OpsAlert[];
}

function withSignal(signal?: AbortSignal) {
  return signal === undefined ? {} : { signal };
}

export function getDashboard(hours: number, signal?: AbortSignal): Promise<OpsDashboard> {
  return apiRequest<OpsDashboard>(`/v1/ops/dashboard?hours=${String(hours)}`, withSignal(signal));
}

export async function listRuns(hours: number, signal?: AbortSignal): Promise<OpsRunSummary[]> {
  const body = await apiRequest<{ runs: OpsRunSummary[] }>(
    `/v1/ops/runs?hours=${String(hours)}`,
    withSignal(signal),
  );
  return body.runs;
}

export async function getTrace(planId: string, signal?: AbortSignal): Promise<OpsTracedRun[]> {
  const body = await apiRequest<{ runs: OpsTracedRun[] }>(
    `/v1/ops/plans/${encodeURIComponent(planId)}/trace`,
    withSignal(signal),
  );
  return body.runs;
}

export async function searchLogs(id: string, signal?: AbortSignal): Promise<OpsLogLine[]> {
  const body = await apiRequest<{ lines: OpsLogLine[] }>(
    `/v1/ops/logs?id=${encodeURIComponent(id)}`,
    withSignal(signal),
  );
  return body.lines;
}

export function getAlerts(signal?: AbortSignal): Promise<OpsAlerts> {
  return apiRequest<OpsAlerts>('/v1/ops/alerts', withSignal(signal));
}
