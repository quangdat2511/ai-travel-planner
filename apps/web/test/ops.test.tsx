import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '../src/api/auth.js';
import type { OpsDashboard, OpsLogLine, OpsTracedRun } from '../src/api/ops.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { OpsPage } from '../src/pages/OpsPage.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function account(role: AuthSession['role']): AuthSession {
  return {
    id: `u-${role}`,
    email: `${role}@example.com`,
    displayName: role,
    role,
    interests: [],
    createdAt: '2026-12-05T14:00:00+07:00',
  };
}

const DASHBOARD: OpsDashboard = {
  window: { from: '2026-12-21T03:00:00.000Z', to: '2026-12-22T03:00:00.000Z', hours: 24 },
  plansPerHour: [
    { hour: '2026-12-22T09:00+07:00', plans: 2 },
    { hour: '2026-12-22T10:00+07:00', plans: 0 },
  ],
  planTimeMs: { count: 2, p50: 31_000, p90: 48_500 },
  requestTimeMs: { count: 4, p50: 15_000, p90: 33_000 },
  toolCalls: { total: 10, correctStructure: 9, share: 0.9 },
  repairRounds: { total: 1, runsWithRepair: 1, agentRuns: 4 },
  violationsBlocked: { byAgent: 3, atSave: 1 },
  limitStops: { toolCalls: 1, timeout: 0, repairRounds: 0 },
  modelErrors: { total: 2, timeouts: 1, byCode: { timeout: 1, http_error: 1 } },
  spend: { windowUsd: 0.0031, totalUsd: 0.42, capUsd: 5, shareOfCap: 0.084, perPlanUsd: 0.0015 },
  slo: {
    rule: 'plan-latency-60s',
    target: 0.9,
    thresholdMs: 60_000,
    windowMinutes: 60,
    lastHour: { good: 3, total: 4, ratio: 0.75 },
  },
  saves: { agent: 2, manual: 1, rejected: 1 },
};

const TRACE: OpsTracedRun[] = [
  {
    runId: 'p-1.build.abcd1234',
    planId: 'p-1',
    phase: 'build_schedule',
    mode: 'agent',
    startedAt: '2026-12-22T03:00:00.000Z',
    durationMs: 4000,
    model: 'deepseek/deepseek-v4.1-flash-1017',
    outcome: 'ok',
    errorCode: null,
    limitReached: null,
    toolCalls: 1,
    toolCallsOk: 0,
    repairRounds: 1,
    blockedViolations: 1,
    inputTokens: 900,
    outputTokens: 120,
    costUsd: 0.0002,
    steps: [
      {
        kind: 'model',
        name: 'deepseek/deepseek-v4.1-flash-1017',
        startedAt: '2026-12-22T03:00:00.000Z',
        durationMs: 1500,
        ok: true,
        detail: { inputTokens: 900, outputTokens: 120, costUsd: 0.0002, costSource: 'provider' },
      },
      {
        kind: 'tool',
        name: 'get_menu',
        startedAt: '2026-12-22T03:00:01.500Z',
        durationMs: 3,
        ok: false,
        detail: { summary: 'Invalid arguments' },
      },
      {
        kind: 'repair',
        name: 'repair 1',
        startedAt: '2026-12-22T03:00:02.000Z',
        durationMs: 0,
        ok: true,
        detail: { round: 1, summary: 'V3 travel time' },
      },
      {
        kind: 'validator',
        name: 'validate_plan',
        startedAt: '2026-12-22T03:00:03.900Z',
        durationMs: 2,
        ok: true,
        detail: { violations: 0, rules: [] },
      },
    ],
  },
];

const LOGS: OpsLogLine[] = [
  {
    time: '2026-12-22T03:00:00.000Z',
    level: 'info',
    service: 'ai-travel-planner-api',
    event: 'plan.requested',
    planId: 'p-1',
    runId: null,
    message: 'A plan request was opened.',
    attrs: { mode: 'agent' },
  },
];

function renderAs(role: AuthSession['role']) {
  return render(
    <AuthProvider loadSession={() => Promise.resolve(account(role))}>
      <OpsPage />
    </AuthProvider>,
  );
}

describe('OpsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('tells a traveler that only an admin reads it, and calls no ops endpoint', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderAs('traveler');

    expect(await screen.findByText(/Chỉ tài khoản admin xem được trang vận hành/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the dashboard numbers to an admin', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(DASHBOARD));
    vi.stubGlobal('fetch', fetchMock);
    renderAs('admin');

    expect(await screen.findByText('31.0 s / 48.5 s')).toBeVisible();
    expect(screen.getByText('90.0%')).toBeVisible();
    expect(screen.getByText('2 lỗi, 1 timeout')).toBeVisible();
    expect(screen.getByText('US$0.4200 / US$5.0000')).toBeVisible();
    expect(screen.getByText('75.0%')).toBeVisible();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/v1/ops/dashboard?hours=24');

    fireEvent.change(screen.getByLabelText(/Khoảng thời gian/), { target: { value: '168' } });
    await waitFor(() => {
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toBe('/v1/ops/dashboard?hours=168');
    });
  });

  it('opens the trace of the plan in ?plan=, with each step and its duration', async () => {
    window.history.replaceState(null, '', '/ops?plan=p-1');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ planId: 'p-1', runs: TRACE }));
    vi.stubGlobal('fetch', fetchMock);
    renderAs('admin');

    expect(await screen.findByText('get_menu')).toBeVisible();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/v1/ops/plans/p-1/trace');
    expect(screen.getByText('repair 1')).toBeVisible();
    expect(screen.getByText('validate_plan')).toBeVisible();
    expect(screen.getByText(/900 token vào, 120 token ra, US\$0.0002 \(provider\)/)).toBeVisible();
    expect(screen.getByText('get_menu').closest('tr')).toHaveClass('ops-bad');
  });

  it('finds the log lines of an id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: 'p-1', lines: LOGS }));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', '/ops?id=p-1');
    renderAs('admin');

    expect(await screen.findByText('plan.requested')).toBeVisible();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/v1/ops/logs?id=p-1');
    expect(screen.getByText('ai-travel-planner-api')).toBeVisible();
    expect(screen.getByText(/10:00:00 22\/12\/2026 \(UTC\+7\)/)).toBeVisible();
  });
});
