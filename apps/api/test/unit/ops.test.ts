import { describe, expect, it, vi } from 'vitest';
import { migrateDown, migrateUp, readMigrations } from '../../src/db/migrate.js';
import { computeDashboard, percentile } from '../../src/ops/metrics.js';
import { alertMessage, alertNotifierFrom } from '../../src/ops/notifier.js';
import { InMemoryOpsStore, PostgresOpsStore, type AlertRecord } from '../../src/ops/store.js';
import { scrub, Telemetry } from '../../src/ops/telemetry.js';
import type { RunRecord } from '../../src/ops/trace.js';
import { pgliteDb } from '../support/pglite.js';

const T0 = Date.parse('2026-12-22T03:00:00Z');

function run(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    runId: `r-${Math.random().toString(16).slice(2, 10)}`,
    planId: 'p-1',
    phase: 'propose_places',
    mode: 'agent',
    startedAt: new Date(T0).toISOString(),
    durationMs: 10_000,
    model: 'fake-model',
    outcome: 'ok',
    errorCode: null,
    limitReached: null,
    toolCalls: 0,
    toolCallsOk: 0,
    repairRounds: 0,
    blockedViolations: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    steps: [],
    ...overrides,
  };
}

function telemetryAt(now: { value: number }, notifier?: (alert: AlertRecord) => Promise<void>) {
  const store = new InMemoryOpsStore();
  const telemetry = new Telemetry({
    store,
    now: () => new Date(now.value),
    ...(notifier === undefined ? {} : { notifier }),
  });
  return { store, telemetry };
}

describe('the SLO alert plan-latency-60s', () => {
  it('counts a request over 60 seconds as bad, and one at 60 seconds as good', async () => {
    const now = { value: T0 + 60_000 };
    const { store, telemetry } = telemetryAt(now);
    telemetry.recordRun(run({ durationMs: 60_000 }));
    telemetry.recordRun(run({ durationMs: 60_000 }));
    telemetry.recordRun(run({ durationMs: 60_000 }));
    await telemetry.flush();
    expect(store.alertList).toEqual([]);

    telemetry.recordRun(run({ durationMs: 60_001 }));
    await telemetry.flush();
    expect(store.alertList).toHaveLength(1);
    expect(store.alertList[0]).toMatchObject({ observed: 0.75, windowRuns: 4, resolvedAt: null });
  });

  it('resolves the alert when the share is back at 90%, and fires again after a new fall', async () => {
    const now = { value: T0 + 60_000 };
    const { store, telemetry } = telemetryAt(now);
    for (let i = 0; i < 3; i += 1) telemetry.recordRun(run({ outcome: 'error' }));
    await telemetry.flush();
    expect(store.alertList).toHaveLength(1);

    for (let i = 0; i < 26; i += 1) telemetry.recordRun(run());
    await telemetry.flush();
    expect(store.alertList[0]?.resolvedAt).toBeNull();

    telemetry.recordRun(run());
    await telemetry.flush();
    expect(store.alertList[0]?.resolvedAt).toBe(new Date(now.value).toISOString());
    expect(store.logs.map((line) => line.event)).toContain('alert.resolved');

    for (let i = 0; i < 2; i += 1) telemetry.recordRun(run({ outcome: 'error' }));
    await telemetry.flush();
    expect(store.alertList).toHaveLength(2);
  });

  it('leaves out runs older than one hour and Save runs', async () => {
    const now = { value: T0 + 3_600_000 + 1 };
    const { store, telemetry } = telemetryAt(now);
    for (let i = 0; i < 3; i += 1) telemetry.recordRun(run({ outcome: 'error' }));
    telemetry.recordRun(run({ phase: 'save', outcome: 'error' }));
    await telemetry.flush();
    expect(store.alertList).toEqual([]);
  });

  it('sends the email once, and marks the alert as notified', async () => {
    const now = { value: T0 + 1000 };
    const sent: AlertRecord[] = [];
    const { store, telemetry } = telemetryAt(now, (alert) => {
      sent.push(alert);
      return Promise.resolve();
    });
    for (let i = 0; i < 5; i += 1) telemetry.recordRun(run({ outcome: 'error' }));
    await telemetry.flush();

    expect(sent).toHaveLength(1);
    expect(store.alertList[0]?.notified).toBe(true);
    expect(store.logs.map((line) => line.event)).toContain('alert.notified');
  });

  it('keeps the alert and logs the failure when the email fails', async () => {
    const now = { value: T0 + 1000 };
    const { store, telemetry } = telemetryAt(now, () =>
      Promise.reject(new Error('Gmail refused the login')),
    );
    for (let i = 0; i < 3; i += 1) telemetry.recordRun(run({ outcome: 'error' }));
    await telemetry.flush();

    expect(store.alertList[0]?.notified).toBe(false);
    const failed = store.logs.find((line) => line.event === 'alert.notify_failed');
    expect(failed).toMatchObject({ level: 'error' });
    expect(failed?.attrs.errorMessage).toBe('Gmail refused the login');
  });

  it('writes an email text that names the rule, the time and the share', () => {
    const message = alertMessage(
      {
        id: 'a-1',
        rule: 'plan-latency-60s',
        firedAt: '2026-12-22T03:00:00.000Z',
        resolvedAt: null,
        observed: 0.5,
        threshold: 0.9,
        windowRuns: 4,
        notified: false,
        message: 'Only 2 of 4 plan requests in the last hour returned within 60 s (target 90%).',
      },
      'https://ai-travel-planner-l9kk.onrender.com/ops',
    );
    expect(message.subject).toContain('plan-latency-60s');
    expect(message.text).toContain('2026-12-22T03:00:00.000Z');
    expect(message.text).toContain('50% of 4 requests');
    expect(message.text).toContain('https://ai-travel-planner-l9kk.onrender.com/ops');
  });
});

describe('the alert email', () => {
  const ALERT: AlertRecord = {
    id: 'a-1',
    rule: 'plan-latency-60s',
    firedAt: '2026-12-22T03:00:00.000Z',
    resolvedAt: null,
    observed: 0.5,
    threshold: 0.9,
    windowRuns: 4,
    notified: false,
    message: 'Only 2 of 4 plan requests in the last hour returned within 60 s (target 90%).',
  };
  const GMAIL = { GMAIL_USER: 'sender@example.com', GMAIL_APP_PASSWORD: 'xxxxxxxxxxxxxxxx' };
  const RESEND = { ALERT_EMAIL_TO: 'ops@example.com', RESEND_API_KEY: 'xxxx-test' };

  it('goes over HTTPS through Resend, also when the Gmail settings are present', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 200 })));
    const notify = alertNotifierFrom(
      { ...RESEND, ...GMAIL, PASSWORD_RESET_PUBLIC_ORIGIN: 'https://app.example.com' },
      send,
    );
    await notify?.(ALERT);

    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer xxxx-test');
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      text: string;
    };
    expect(body).toMatchObject({
      from: 'onboarding@resend.dev',
      to: ['ops@example.com'],
      subject: '[AI Travel Planner] Alert plan-latency-60s fired',
    });
    expect(body.text).toContain('https://app.example.com/ops');
  });

  it('uses the verified sender when there is one', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 200 })));
    await alertNotifierFrom(
      { ...RESEND, PASSWORD_RESET_FROM: 'no-reply@example.com' },
      send,
    )?.(ALERT);
    const body = send.mock.calls[0]?.[1]?.body;
    expect(JSON.parse(typeof body === 'string' ? body : '{}')).toMatchObject({
      from: 'no-reply@example.com',
    });
  });

  it('fails when the provider refuses it, and the error holds no address and no key', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 403 })));
    const notify = alertNotifierFrom(RESEND, send);
    await expect(notify?.(ALERT)).rejects.toThrow('Email provider returned HTTP 403.');
  });

  it('is off without an address or without a provider, and Gmail is the second choice', () => {
    expect(alertNotifierFrom({ ...GMAIL, RESEND_API_KEY: 'xxxx-test' })).toBeNull();
    expect(alertNotifierFrom({ ALERT_EMAIL_TO: 'ops@example.com' })).toBeNull();
    expect(alertNotifierFrom({ ALERT_EMAIL_TO: 'ops@example.com', ...GMAIL })).not.toBeNull();
  });
});

describe('log lines', () => {
  it('replace every email address in the message and in text attributes', async () => {
    const lines: string[] = [];
    const store = new InMemoryOpsStore();
    const telemetry = new Telemetry({ store, write: (line) => lines.push(line) });
    telemetry.log('error', 'error', 'Key (email)=(an.nguyen@example.com) already exists.', {
      attrs: { detail: 'to binh@example.vn', count: 2 },
    });
    await telemetry.flush();

    expect(lines.join('\n')).not.toContain('@example');
    expect(store.logs[0]?.message).toBe('Key (email)=([email]) already exists.');
    expect(store.logs[0]?.attrs).toEqual({ detail: 'to [email]', count: 2 });
    expect(scrub('no address here')).toBe('no address here');
  });

  it('put the attributes at the top level of the stdout line', async () => {
    const lines: string[] = [];
    const telemetry = new Telemetry({
      store: new InMemoryOpsStore(),
      write: (line) => lines.push(line),
      now: () => new Date(T0),
    });
    telemetry.log('info', 'plan.requested', 'A plan request was opened.', {
      planId: 'p-1',
      attrs: { mode: 'agent' },
    });
    await telemetry.flush();
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({
      time: new Date(T0).toISOString(),
      level: 'info',
      service: 'ai-travel-planner-api',
      event: 'plan.requested',
      planId: 'p-1',
      runId: null,
      message: 'A plan request was opened.',
      mode: 'agent',
    });
  });

  it('never fail the caller when the store fails, and say so on stdout', async () => {
    const lines: string[] = [];
    const store = new InMemoryOpsStore();
    store.appendLog = () => Promise.reject(new Error('database is down'));
    const telemetry = new Telemetry({ store, write: (line) => lines.push(line) });
    telemetry.log('info', 'plan.requested', 'A plan request was opened.');
    await telemetry.flush();
    expect(lines.map((line) => (JSON.parse(line) as { event: string }).event)).toEqual([
      'plan.requested',
      'ops.store_failed',
    ]);
  });
});

describe('the dashboard', () => {
  it('takes the nearest-rank percentile', () => {
    const values = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
    expect(percentile(values, 50)).toBe(5);
    expect(percentile(values, 90)).toBe(9);
    expect(percentile([42], 90)).toBe(42);
    expect(percentile([], 50)).toBeNull();
  });

  it('counts plans in the hour of their city time, and adds the two phases of a plan', () => {
    const now = new Date('2026-12-22T05:30:00Z'); // 12:30 in the city
    const board = computeDashboard({
      now,
      hours: 3,
      totalCostUsd: 0.5,
      capUsd: 10,
      runs: [
        run({ planId: 'a', startedAt: '2026-12-22T03:10:00Z', durationMs: 20_000 }),
        run({ planId: 'a', phase: 'build_schedule', startedAt: '2026-12-22T03:12:00Z' }),
        run({ planId: 'b', startedAt: '2026-12-22T05:05:00Z', durationMs: 4_000 }),
        run({ planId: 'c', startedAt: '2026-12-22T01:00:00Z' }),
        run({
          planId: 'b',
          phase: 'build_schedule',
          startedAt: '2026-12-22T05:06:00Z',
          outcome: 'limit',
          limitReached: 'timeout',
          durationMs: 90_000,
        }),
      ],
    });

    expect(board.plansPerHour).toEqual([
      { hour: '2026-12-22T09:00+07:00', plans: 0 },
      { hour: '2026-12-22T10:00+07:00', plans: 1 },
      { hour: '2026-12-22T11:00+07:00', plans: 0 },
      { hour: '2026-12-22T12:00+07:00', plans: 1 },
    ]);
    expect(board.planTimeMs).toEqual({ count: 2, p50: 30_000, p90: 94_000 });
    expect(board.limitStops).toEqual({ toolCalls: 0, timeout: 1, repairRounds: 0 });
    expect(board.spend).toMatchObject({ totalUsd: 0.5, capUsd: 10, shareOfCap: 0.05 });
    expect(board.slo.lastHour).toEqual({ good: 1, total: 2, ratio: 0.5 });
  });
});

describe('PostgresOpsStore and migration 0006', () => {
  it('stores and reads logs, runs and alerts, and the migration goes down cleanly', async () => {
    const db = await pgliteDb();
    // Up to 0006 only, so that migrateDown below reverts 0006 and not a later migration.
    const migrations = (await readMigrations()).filter(({ version }) => version <= '0006');
    await migrateUp(db, migrations);
    const store = new PostgresOpsStore(db);

    await store.appendLog({
      time: '2026-12-22T03:00:00.000Z',
      level: 'info',
      service: 'ai-travel-planner-api',
      event: 'plan.requested',
      planId: 'p-1',
      runId: null,
      message: 'A plan request was opened.',
      attrs: { mode: 'agent' },
    });
    const stored = run({
      runId: 'p-1.propose.abcd1234',
      costUsd: 0.0012,
      steps: [
        {
          kind: 'tool',
          name: 'search_places',
          startedAt: '2026-12-22T03:00:01.000Z',
          durationMs: 5,
          ok: true,
          detail: { summary: '8 places' },
        },
      ],
    });
    await store.appendRun(stored);
    await store.appendRun(stored);

    expect(await store.logsFor('p-1', 10)).toEqual([
      expect.objectContaining({ event: 'plan.requested', attrs: { mode: 'agent' } }),
    ]);
    expect(await store.logsFor('p-1.propose.abcd1234', 10)).toEqual([]);
    expect(await store.runsOfPlan('p-1')).toEqual([stored]);
    expect(await store.runsSince(new Date(T0 + 1))).toEqual([]);
    expect(await store.totalCostUsd()).toBeCloseTo(0.0012, 10);

    const alert: AlertRecord = {
      id: 'a-1',
      rule: 'plan-latency-60s',
      firedAt: '2026-12-22T03:05:00.000Z',
      resolvedAt: null,
      observed: 0.5,
      threshold: 0.9,
      windowRuns: 4,
      notified: false,
      message: 'Only 2 of 4.',
    };
    await store.insertAlert(alert);
    expect(await store.openAlert('plan-latency-60s')).toEqual(alert);
    await store.markNotified('a-1');
    await store.resolveAlert('a-1', new Date('2026-12-22T04:00:00Z'));
    expect(await store.openAlert('plan-latency-60s')).toBeNull();
    expect(await store.alerts(10)).toEqual([
      { ...alert, notified: true, resolvedAt: '2026-12-22T04:00:00.000Z' },
    ]);

    const tables = async () =>
      (
        await db.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'ops_%' ORDER BY 1",
        )
      ).map((row) => row.table_name);
    expect(await tables()).toEqual(['ops_alerts', 'ops_logs', 'ops_runs']);
    await migrateDown(db, migrations);
    expect(await tables()).toEqual([]);
    await db.close();
  }, 30_000);
});
