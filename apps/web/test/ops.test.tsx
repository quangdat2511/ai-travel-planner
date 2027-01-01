import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '../src/api/auth.js';
import type { CompanionReport } from '../src/api/companions.js';
import type { OpsDashboard, OpsLogLine, OpsTracedRun } from '../src/api/ops.js';
import type { StopReport } from '../src/api/reports.js';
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

  it('draws one bar for each day when the window is longer than two days', async () => {
    // 720 bars do not fit in the card: each one gets a width of 0, and the chart looks empty.
    const plansPerHour = Array.from({ length: 72 }, (_, index) => ({
      hour: `2026-12-${String(20 + Math.floor(index / 24))}T${String(index % 24).padStart(2, '0')}:00+07:00`,
      plans: index === 1 || index === 23 || index === 24 ? 1 : 0,
    }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...DASHBOARD, plansPerHour })));
    renderAs('admin');

    const chart = await screen.findByRole('list', { name: 'Số plan mỗi ngày' });
    expect([...chart.children].map((bar) => bar.getAttribute('title'))).toEqual([
      '2026-12-20: 2 plan',
      '2026-12-21: 1 plan',
      '2026-12-22: 0 plan',
    ]);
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

  it('lists the reports of stops, and opens the log of the run of a report', async () => {
    const reported: StopReport = {
      id: 'r-1',
      planId: 'p-1',
      tripId: 't-1',
      groupId: 'g-1',
      reporterId: 'u-binh',
      dayIndex: 0,
      stopIndex: 1,
      date: '2026-12-12',
      placeId: 'banh-mi-anh',
      arrive: '08:00',
      leave: '09:00',
      reason: 'wrong_price',
      note: 'Giá 30.000 ₫',
      runId: 'p-1.build.abcd1234',
      planRevision: 3,
      createdAt: '2026-12-22T10:00:00+07:00',
    };
    const fetchMock = vi.fn((input: string) => {
      const url = input;
      if (url.startsWith('/v1/ops/reports')) {
        return Promise.resolve(jsonResponse({ items: [reported] }));
      }
      return Promise.resolve(jsonResponse({ id: reported.runId, lines: LOGS }));
    });
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', '/ops?tab=reports');
    renderAs('admin');

    expect(await screen.findByText('Sai giá')).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/ops/reports?limit=200');
    expect(screen.getByText(/banh-mi-anh · 2026-12-12 08:00–09:00/)).toBeVisible();
    expect(screen.getByText('Giá 30.000 ₫')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Log của lượt chạy' }));
    expect(await screen.findByText('plan.requested')).toBeVisible();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
      `/v1/ops/logs?id=${encodeURIComponent('p-1.build.abcd1234')}`,
    );
  });

  it('lists the reports of companions with who, why and when', async () => {
    const reports: CompanionReport[] = [
      {
        id: 'cr-2',
        reporterId: 'u-an',
        reportedId: 'u-binh',
        reason: 'fake_profile',
        note: 'Ảnh không phải của người này',
        createdAt: '2026-12-22T14:10:00+07:00',
      },
      {
        id: 'cr-1',
        reporterId: 'u-chi',
        reportedId: 'u-dung',
        reason: 'spam',
        note: null,
        createdAt: '2026-12-21T09:00:00+07:00',
      },
    ];
    const fetchMock = vi.fn((input: string) =>
      Promise.resolve(
        input.startsWith('/v1/ops/companion-reports')
          ? jsonResponse({ items: reports })
          : jsonResponse(DASHBOARD),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderAs('admin');

    fireEvent.click(await screen.findByRole('tab', { name: 'Báo cáo bạn đồng hành' }));

    const first = (await screen.findByText('Hồ sơ giả mạo')).closest('tr');
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/v1/ops/companion-reports?limit=200');
    const cells = [...(first?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent);
    expect(cells).toEqual([
      '14:10:00 22/12/2026 (UTC+7)',
      'u-an',
      'u-binh',
      'Hồ sơ giả mạo',
      'Ảnh không phải của người này',
    ]);
    // The API sends the newest report first, and the page keeps that order.
    expect(screen.getAllByRole('row').map((row) => row.lastChild?.textContent)).toEqual([
      'Ghi chú',
      'Ảnh không phải của người này',
      '',
    ]);
    expect(screen.getByText('Spam / quảng cáo')).toBeVisible();
  });

  it('opens the reports of companions from ?tab=companion-reports, and says when there is none', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', '/ops?tab=companion-reports');
    renderAs('admin');

    expect(await screen.findByText('Chưa có báo cáo bạn đồng hành nào.')).toBeVisible();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/v1/ops/companion-reports?limit=200');
  });

  it('shows the error when the reports of companions cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse({ type: 'internal', title: 'Broken' }, 500))),
    );
    window.history.replaceState(null, '', '/ops?tab=companion-reports');
    renderAs('admin');

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Báo cáo bạn đồng hành' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.queryByText('Chưa có báo cáo bạn đồng hành nào.')).toBeNull();
  });
});
