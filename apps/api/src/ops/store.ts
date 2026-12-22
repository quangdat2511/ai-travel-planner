import type { SqlClient } from '../db/db.js';
import type { RunRecord } from './trace.js';

export type LogLevel = 'info' | 'warn' | 'error';

/** One structured log line (docs/contract/ops.md, section 3). */
export interface LogLine {
  time: string;
  level: LogLevel;
  service: string;
  event: string;
  planId: string | null;
  runId: string | null;
  message: string;
  attrs: Record<string, unknown>;
}

export interface AlertRecord {
  id: string;
  rule: string;
  firedAt: string;
  resolvedAt: string | null;
  /** The share of good runs in the window when the alert fired. */
  observed: number;
  threshold: number;
  windowRuns: number;
  notified: boolean;
  message: string;
}

export interface OpsStore {
  appendLog(line: LogLine): Promise<void>;
  appendRun(run: RunRecord): Promise<void>;
  /** Every log line whose plan id or run id is `id`, oldest first. */
  logsFor(id: string, limit: number): Promise<LogLine[]>;
  runsOfPlan(planId: string): Promise<RunRecord[]>;
  runsSince(since: Date): Promise<RunRecord[]>;
  totalCostUsd(): Promise<number>;
  openAlert(rule: string): Promise<AlertRecord | null>;
  insertAlert(alert: AlertRecord): Promise<void>;
  resolveAlert(id: string, at: Date): Promise<void>;
  markNotified(id: string): Promise<void>;
  alerts(limit: number): Promise<AlertRecord[]>;
}

export class InMemoryOpsStore implements OpsStore {
  readonly logs: LogLine[] = [];
  readonly runs: RunRecord[] = [];
  readonly alertList: AlertRecord[] = [];

  appendLog(line: LogLine): Promise<void> {
    this.logs.push(line);
    return Promise.resolve();
  }

  appendRun(run: RunRecord): Promise<void> {
    this.runs.push(run);
    return Promise.resolve();
  }

  logsFor(id: string, limit: number): Promise<LogLine[]> {
    return Promise.resolve(
      this.logs.filter((line) => line.planId === id || line.runId === id).slice(0, limit),
    );
  }

  runsOfPlan(planId: string): Promise<RunRecord[]> {
    return Promise.resolve(byStart(this.runs.filter((run) => run.planId === planId)));
  }

  runsSince(since: Date): Promise<RunRecord[]> {
    const from = since.getTime();
    return Promise.resolve(byStart(this.runs.filter((run) => Date.parse(run.startedAt) >= from)));
  }

  totalCostUsd(): Promise<number> {
    return Promise.resolve(this.runs.reduce((sum, run) => sum + run.costUsd, 0));
  }

  openAlert(rule: string): Promise<AlertRecord | null> {
    return Promise.resolve(
      this.alertList.find((alert) => alert.rule === rule && alert.resolvedAt === null) ?? null,
    );
  }

  insertAlert(alert: AlertRecord): Promise<void> {
    this.alertList.push({ ...alert });
    return Promise.resolve();
  }

  resolveAlert(id: string, at: Date): Promise<void> {
    const alert = this.alertList.find((a) => a.id === id);
    if (alert !== undefined) alert.resolvedAt = at.toISOString();
    return Promise.resolve();
  }

  markNotified(id: string): Promise<void> {
    const alert = this.alertList.find((a) => a.id === id);
    if (alert !== undefined) alert.notified = true;
    return Promise.resolve();
  }

  alerts(limit: number): Promise<AlertRecord[]> {
    return Promise.resolve(
      [...this.alertList].sort((a, b) => b.firedAt.localeCompare(a.firedAt)).slice(0, limit),
    );
  }
}

function byStart(runs: RunRecord[]): RunRecord[] {
  return [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

interface LogRow {
  time: Date | string;
  level: LogLevel;
  service: string;
  event: string;
  plan_id: string | null;
  run_id: string | null;
  message: string;
  attrs: Record<string, unknown> | string;
}

interface RunRow {
  run_id: string;
  plan_id: string;
  phase: RunRecord['phase'];
  mode: RunRecord['mode'];
  started_at: Date | string;
  duration_ms: number;
  model: string | null;
  outcome: RunRecord['outcome'];
  error_code: string | null;
  limit_reached: RunRecord['limitReached'];
  tool_calls: number;
  tool_calls_ok: number;
  repair_rounds: number;
  blocked_violations: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | string;
  steps: RunRecord['steps'] | string;
}

interface AlertRow {
  id: string;
  rule: string;
  fired_at: Date | string;
  resolved_at: Date | string | null;
  observed: number | string;
  threshold: number | string;
  window_runs: number;
  notified: boolean;
  message: string;
}

export class PostgresOpsStore implements OpsStore {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async appendLog(line: LogLine): Promise<void> {
    await this.#db.query(
      `INSERT INTO ops_logs (time, level, service, event, plan_id, run_id, message, attrs)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        line.time,
        line.level,
        line.service,
        line.event,
        line.planId,
        line.runId,
        line.message,
        JSON.stringify(line.attrs),
      ],
    );
  }

  async appendRun(run: RunRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO ops_runs (run_id, plan_id, phase, mode, started_at, duration_ms, model, outcome,
         error_code, limit_reached, tool_calls, tool_calls_ok, repair_rounds, blocked_violations,
         input_tokens, output_tokens, cost_usd, steps)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       ON CONFLICT (run_id) DO NOTHING`,
      [
        run.runId,
        run.planId,
        run.phase,
        run.mode,
        run.startedAt,
        run.durationMs,
        run.model,
        run.outcome,
        run.errorCode,
        run.limitReached,
        run.toolCalls,
        run.toolCallsOk,
        run.repairRounds,
        run.blockedViolations,
        run.inputTokens,
        run.outputTokens,
        run.costUsd,
        JSON.stringify(run.steps),
      ],
    );
  }

  async logsFor(id: string, limit: number): Promise<LogLine[]> {
    const rows = await this.#db.query<LogRow>(
      `SELECT time, level, service, event, plan_id, run_id, message, attrs FROM ops_logs
       WHERE plan_id = $1 OR run_id = $1 ORDER BY time, id LIMIT $2`,
      [id, limit],
    );
    return rows.map(logOf);
  }

  async runsOfPlan(planId: string): Promise<RunRecord[]> {
    const rows = await this.#db.query<RunRow>(
      'SELECT * FROM ops_runs WHERE plan_id = $1 ORDER BY started_at',
      [planId],
    );
    return rows.map(runOf);
  }

  async runsSince(since: Date): Promise<RunRecord[]> {
    const rows = await this.#db.query<RunRow>(
      'SELECT * FROM ops_runs WHERE started_at >= $1 ORDER BY started_at',
      [since.toISOString()],
    );
    return rows.map(runOf);
  }

  async totalCostUsd(): Promise<number> {
    const rows = await this.#db.query<{ total: number | string | null }>(
      'SELECT sum(cost_usd) AS total FROM ops_runs',
    );
    return Number(rows[0]?.total ?? 0);
  }

  async openAlert(rule: string): Promise<AlertRecord | null> {
    const rows = await this.#db.query<AlertRow>(
      `SELECT * FROM ops_alerts WHERE rule = $1 AND resolved_at IS NULL
       ORDER BY fired_at DESC LIMIT 1`,
      [rule],
    );
    const row = rows[0];
    return row === undefined ? null : alertOf(row);
  }

  async insertAlert(alert: AlertRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO ops_alerts (id, rule, fired_at, resolved_at, observed, threshold, window_runs,
         notified, message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        alert.id,
        alert.rule,
        alert.firedAt,
        alert.resolvedAt,
        alert.observed,
        alert.threshold,
        alert.windowRuns,
        alert.notified,
        alert.message,
      ],
    );
  }

  async resolveAlert(id: string, at: Date): Promise<void> {
    await this.#db.query('UPDATE ops_alerts SET resolved_at = $2 WHERE id = $1', [
      id,
      at.toISOString(),
    ]);
  }

  async markNotified(id: string): Promise<void> {
    await this.#db.query('UPDATE ops_alerts SET notified = true WHERE id = $1', [id]);
  }

  async alerts(limit: number): Promise<AlertRecord[]> {
    const rows = await this.#db.query<AlertRow>(
      'SELECT * FROM ops_alerts ORDER BY fired_at DESC LIMIT $1',
      [limit],
    );
    return rows.map(alertOf);
  }
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function json<T>(value: T | string): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
}

function logOf(row: LogRow): LogLine {
  return {
    time: iso(row.time),
    level: row.level,
    service: row.service,
    event: row.event,
    planId: row.plan_id,
    runId: row.run_id,
    message: row.message,
    attrs: json(row.attrs),
  };
}

function runOf(row: RunRow): RunRecord {
  return {
    runId: row.run_id,
    planId: row.plan_id,
    phase: row.phase,
    mode: row.mode,
    startedAt: iso(row.started_at),
    durationMs: row.duration_ms,
    model: row.model,
    outcome: row.outcome,
    errorCode: row.error_code,
    limitReached: row.limit_reached,
    toolCalls: row.tool_calls,
    toolCallsOk: row.tool_calls_ok,
    repairRounds: row.repair_rounds,
    blockedViolations: row.blocked_violations,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: Number(row.cost_usd),
    steps: json(row.steps),
  };
}

function alertOf(row: AlertRow): AlertRecord {
  return {
    id: row.id,
    rule: row.rule,
    firedAt: iso(row.fired_at),
    resolvedAt: row.resolved_at === null ? null : iso(row.resolved_at),
    observed: Number(row.observed),
    threshold: Number(row.threshold),
    windowRuns: row.window_runs,
    notified: row.notified,
    message: row.message,
  };
}
