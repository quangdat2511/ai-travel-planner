import { randomUUID } from 'node:crypto';
import type { PlanAgentRunLog } from '../plans/agent.js';
import type { AlertRecord, LogLevel, LogLine, OpsStore } from './store.js';
import type { RunRecord } from './trace.js';

/**
 * The service level objective of PA5.md: 90% of the plan requests in the last hour return a
 * result to the user within 60 seconds. A request that fails counts as a bad one.
 */
export const PLAN_LATENCY_SLO = {
  rule: 'plan-latency-60s',
  thresholdMs: 60_000,
  target: 0.9,
  windowMs: 3_600_000,
  /** Below this many requests in the window, the alert neither fires nor resolves. */
  minRuns: 3,
} as const;

export type AlertNotifier = (alert: AlertRecord) => Promise<void>;

export interface LogContext {
  planId?: string | null;
  runId?: string | null;
  attrs?: Record<string, unknown>;
}

export interface TelemetryOptions {
  store: OpsStore;
  service?: string;
  /** Receives each log line as one JSON text. The server writes it to stdout. */
  write?: (line: string) => void;
  notifier?: AlertNotifier | null;
  now?: () => Date;
  newId?: () => string;
}

/** Writes the structured log, stores agent runs, and runs the SLO alert after each run. */
export class Telemetry {
  readonly store: OpsStore;
  readonly #service: string;
  readonly #write: (line: string) => void;
  readonly #notifier: AlertNotifier | null;
  readonly #now: () => Date;
  readonly #newId: () => string;
  readonly #pending = new Set<Promise<void>>();
  /** Runs are stored and the alert rule runs one at a time, so one fall fires one alert. */
  #runQueue: Promise<void> = Promise.resolve();

  constructor(options: TelemetryOptions) {
    this.store = options.store;
    this.#service = options.service ?? 'ai-travel-planner-api';
    this.#write =
      options.write ??
      (() => {
        // No output by default: the tests read the store.
      });
    this.#notifier = options.notifier ?? null;
    this.#now = options.now ?? (() => new Date());
    this.#newId = options.newId ?? randomUUID;
  }

  log(level: LogLevel, event: string, message: string, context: LogContext = {}): void {
    const line: LogLine = {
      time: this.#now().toISOString(),
      level,
      service: this.#service,
      event,
      planId: context.planId ?? null,
      runId: context.runId ?? null,
      message: scrub(message),
      attrs: scrubAttrs(context.attrs ?? {}),
    };
    this.#emit(line);
    this.#track(this.store.appendLog(line));
  }

  /** The `Logger` of app.ts: an error, with its name, code and status, never a stack of data. */
  error(message: string, error: unknown): void {
    this.log('error', 'error', message, { attrs: errorAttrs(error) });
  }

  /** Stores one finished run, logs it, and runs the alert rule for agent runs. */
  recordRun(run: RunRecord): void {
    this.log(run.outcome === 'error' ? 'error' : 'info', 'run.finished', runMessage(run), {
      planId: run.planId,
      runId: run.runId,
      attrs: {
        phase: run.phase,
        mode: run.mode,
        durationMs: run.durationMs,
        outcome: run.outcome,
        errorCode: run.errorCode,
        limitReached: run.limitReached,
        toolCalls: run.toolCalls,
        toolCallsOk: run.toolCallsOk,
        repairRounds: run.repairRounds,
        blockedViolations: run.blockedViolations,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        costUsd: run.costUsd,
      },
    });
    const work = this.#runQueue.then(async () => {
      await this.store.appendRun(run);
      if (run.phase !== 'save') await this.evaluateSlo();
    });
    // The next run waits for this one, even when this one failed.
    this.#runQueue = work.catch(() => undefined);
    this.#track(work);
  }

  /** The run log of the agent, as a run of the trace. */
  recordAgentLog(log: PlanAgentRunLog): void {
    const planId = log.planId ?? 'no-plan';
    const tools = log.steps.filter((step) => step.kind === 'tool');
    const costUsd = log.steps.reduce((sum, step) => sum + (step.detail.costUsd ?? 0), 0);
    this.recordRun({
      runId: `${planId}.${log.phase === 'propose_places' ? 'propose' : 'build'}.${this.#newId().slice(0, 8)}`,
      planId,
      phase: log.phase,
      mode: 'agent',
      startedAt: log.startedAt,
      durationMs: log.durationMs,
      model: log.model,
      outcome: log.outcome === 'error' ? 'error' : log.limitReached === null ? 'ok' : 'limit',
      errorCode: log.errorCode,
      limitReached: log.limitReached,
      toolCalls: tools.length,
      toolCallsOk: tools.filter((step) => step.ok).length,
      repairRounds: log.repairRounds,
      blockedViolations: log.blockedViolations.length,
      inputTokens: log.usage.inputTokens,
      outputTokens: log.usage.outputTokens,
      costUsd,
      steps: log.steps,
    });
  }

  /** Fires the SLO alert when the window falls below the target, and resolves it above. */
  async evaluateSlo(): Promise<void> {
    const now = this.#now();
    const runs = (
      await this.store.runsSince(new Date(now.getTime() - PLAN_LATENCY_SLO.windowMs))
    ).filter((run) => run.phase !== 'save');
    if (runs.length < PLAN_LATENCY_SLO.minRuns) return;
    const good = runs.filter(isGoodRun).length;
    const observed = good / runs.length;
    const open = await this.store.openAlert(PLAN_LATENCY_SLO.rule);

    if (observed < PLAN_LATENCY_SLO.target && open === null) {
      const alert: AlertRecord = {
        id: this.#newId(),
        rule: PLAN_LATENCY_SLO.rule,
        firedAt: now.toISOString(),
        resolvedAt: null,
        observed,
        threshold: PLAN_LATENCY_SLO.target,
        windowRuns: runs.length,
        notified: false,
        message: `Only ${String(good)} of ${String(runs.length)} plan requests in the last hour returned within 60 s (target 90%).`,
      };
      await this.store.insertAlert(alert);
      this.log('warn', 'alert.fired', alert.message, {
        attrs: { alertId: alert.id, rule: alert.rule, observed, windowRuns: runs.length },
      });
      if (this.#notifier !== null) {
        try {
          await this.#notifier(alert);
          await this.store.markNotified(alert.id);
          this.log('info', 'alert.notified', 'The alert email was sent.', {
            attrs: { alertId: alert.id },
          });
        } catch (error) {
          this.log('error', 'alert.notify_failed', 'The alert email was not sent.', {
            attrs: { alertId: alert.id, ...errorAttrs(error) },
          });
        }
      }
    } else if (observed >= PLAN_LATENCY_SLO.target && open !== null) {
      await this.store.resolveAlert(open.id, now);
      this.log(
        'info',
        'alert.resolved',
        `The share of good plan requests is back at ${pct(observed)}.`,
        {
          attrs: { alertId: open.id, rule: open.rule, observed, windowRuns: runs.length },
        },
      );
    }
  }

  /** Waits for every store write that started. The tests call it before they read the store. */
  async flush(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all([...this.#pending]);
  }

  #emit(line: LogLine): void {
    const { attrs, ...head } = line;
    this.#write(JSON.stringify({ ...head, ...attrs }));
  }

  #track(work: Promise<void>): void {
    const tracked = work.catch((error: unknown) => {
      // A failed write never fails the request. It goes to the output only, not to the store.
      this.#emit({
        time: this.#now().toISOString(),
        level: 'error',
        service: this.#service,
        event: 'ops.store_failed',
        planId: null,
        runId: null,
        message: 'A log line or a run was not stored.',
        attrs: errorAttrs(error),
      });
    });
    this.#pending.add(tracked);
    void tracked.finally(() => this.#pending.delete(tracked));
  }
}

export function isGoodRun(run: RunRecord): boolean {
  return run.outcome !== 'error' && run.durationMs <= PLAN_LATENCY_SLO.thresholdMs;
}

function runMessage(run: RunRecord): string {
  const seconds = (run.durationMs / 1000).toFixed(1);
  if (run.outcome === 'error')
    return `${run.phase} failed after ${seconds} s (${run.errorCode ?? 'error'}).`;
  if (run.outcome === 'limit')
    return `${run.phase} stopped at the ${run.limitReached ?? ''} limit after ${seconds} s.`;
  return `${run.phase} finished in ${seconds} s.`;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(0)}%`;
}

// A database error can quote a row, for example an email address in a unique key. The log keeps
// no email address (brief, section 3), so every text loses them before it is written.
const EMAIL = /[^\s@"'<>()]+@[^\s@"'<>()]+\.[^\s@"'<>()]+/g;

export function scrub(text: string): string {
  return text.replace(EMAIL, '[email]');
}

function scrubAttrs(attrs: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(attrs).map(([key, value]) => [
      key,
      typeof value === 'string' ? scrub(value) : value,
    ]),
  );
}

function errorAttrs(error: unknown): Record<string, unknown> {
  if (error === null || error === undefined) return {};
  if (!(error instanceof Error)) {
    if (typeof error === 'string') return { error: error.slice(0, 300) };
    if (typeof error !== 'object') return { error: typeof error };
    return Object.fromEntries(
      Object.entries(error as Record<string, unknown>)
        .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
        .map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 300) : value]),
    );
  }
  const extra = error as Error & { code?: unknown; status?: unknown; reason?: unknown };
  return {
    errorName: error.name,
    errorMessage: error.message.slice(0, 300),
    ...(typeof extra.code === 'string' ? { errorCode: extra.code } : {}),
    ...(typeof extra.status === 'number' ? { httpStatus: extra.status } : {}),
    ...(typeof extra.reason === 'string' ? { reason: extra.reason } : {}),
  };
}
