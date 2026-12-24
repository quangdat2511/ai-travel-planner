// docs/contract/ops.md: logs found by one id, the trace of a plan, the dashboard and the SLO alert.
import type { Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import type { LogLine } from '../../src/ops/store.js';
import type { RunRecord } from '../../src/ops/trace.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { ModelPlanAgent } from '../../src/plans/agent.js';
import {
  FakeModelClient,
  ModelClientError,
  type FakeModelStep,
} from '../../src/plans/model-client.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { makeTestApp } from '../support/app.js';
import { AN } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { PLACES, TOKENS } from '../support/fixtures.js';
import { world } from '../support/groups-contract.js';
import {
  confirmPlaces,
  createTrip,
  expectPlan,
  expectTrip,
  savePlan,
  startPlan,
} from '../support/plans-contract.js';

const WINDOW = { title: 'Museum weekend', startDate: '2026-12-12', endDate: '2026-12-13' };
const ENDPOINTS = [
  '/v1/ops/dashboard',
  '/v1/ops/runs',
  '/v1/ops/plans/p-1/trace',
  '/v1/ops/logs?id=p-1',
  '/v1/ops/alerts',
];

function get(app: Express, path: string, token: string | null = TOKENS.admin): request.Test {
  const req = request(app).get(path);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
}

function agentApp(steps: FakeModelStep[], capUsd?: number) {
  const modelClient = new FakeModelClient(steps, 'deepseek/deepseek-v4.1-flash-1017');
  const test = makeTestApp({
    ...(capUsd === undefined ? {} : { modelSpendCapUsd: capUsd }),
    planAgentFactory: (_fallback, { now, telemetry }) =>
      new ModelPlanAgent({
        modelClient,
        toolDeps: {
          accounts: new InMemoryAccountRepository(),
          groups: new InMemoryGroupRepository(),
          userPlaces: new InMemoryUserPlaceRepository(),
          places: new InMemoryPlaceRepository(PLACES),
          menuOf: () => [],
        },
        now,
        onRunLog: (log) => {
          telemetry.recordAgentLog(log);
        },
        onRunFailed: (log) => {
          telemetry.recordAgentLog(log);
        },
      }),
  });
  return { ...test, modelClient };
}

function scheduleFor(memberId: string) {
  return {
    days: [
      {
        date: WINDOW.startDate,
        stops: [
          {
            placeId: 'banh-mi-anh',
            arrive: '08:00',
            leave: '09:00',
            items: [{ memberId, itemId: 'banh-mi-anh-item' }],
          },
        ],
      },
    ],
  };
}

// The propose phase searches once, then answers 8 places. The build phase sends one tool call with
// the wrong structure and one right one, answers a schedule that breaks the schema, and repairs it.
function fullScript(memberId: string): FakeModelStep[] {
  return [
    {
      toolCalls: [{ id: 's-1', name: 'search_places', arguments: '{"limit":8}' }],
      costUsd: 0.0004,
    },
    {
      content: JSON.stringify({
        places: PLACES.slice(0, 8).map(({ id }) => ({ placeId: id, reason: 'Matches interests' })),
        dayFrame: 'Start with breakfast',
      }),
      costUsd: 0.0003,
    },
    {
      toolCalls: [
        { id: 'm-1', name: 'get_menu', arguments: '{"placeId":5}' },
        { id: 'm-2', name: 'get_menu', arguments: '{"placeId":"banh-mi-anh"}' },
      ],
      costUsd: 0.0002,
    },
    { content: JSON.stringify({ schedule: { days: 'tomorrow' } }), costUsd: 0.0002 },
    { content: JSON.stringify({ schedule: scheduleFor(memberId) }), costUsd: 0.0001 },
  ];
}

async function savedAgentPlan(proposeMs = 0) {
  let memberId = '';
  let firstCall: () => void = () => undefined;
  const steps = fullScript('placeholder');
  const test = agentApp([
    () => {
      firstCall();
      return {
        toolCalls: [{ id: 's-1', name: 'search_places', arguments: '{"limit":8}' }],
        costUsd: 0.0004,
      };
    },
    ...steps.slice(1, 4),
    () => ({ content: JSON.stringify({ schedule: scheduleFor(memberId) }), costUsd: 0.0001 }),
  ]);
  // The first model call takes `proposeMs` on the test clock.
  firstCall = () => {
    test.clock.advance(proposeMs);
  };
  const { an, group } = await world(test.app);
  memberId = an.account.id;
  const trip = expectTrip(await createTrip(test.app, an.token, group.id, WINDOW), 201);
  const proposed = expectPlan(await startPlan(test.app, an.token, trip.id, {}), 201);
  expectPlan(await confirmPlaces(test.app, an.token, proposed.id, {}));
  const saved = expectPlan(await savePlan(test.app, an.token, proposed.id, {}));
  await test.telemetry.flush();
  return { ...test, an, planId: saved.id };
}

describe('section 2: only an admin reads the ops pages', () => {
  it.each(ENDPOINTS)('answers 401 to %s without a session', async (path) => {
    const { app } = makeTestApp();
    expectProblem(await get(app, path, null), 'unauthenticated');
  });

  it.each(ENDPOINTS)('answers 403 to %s for a traveler and a business account', async (path) => {
    const { app } = makeTestApp();
    expectProblem(await get(app, path, TOKENS.an), 'forbidden');
    expectProblem(await get(app, path, TOKENS.business), 'forbidden');
  });

  it('answers 405 with Allow: GET to another method', async () => {
    const { app } = makeTestApp();
    const res = await request(app)
      .post('/v1/ops/dashboard')
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expectProblem(res, 'method-not-allowed');
    expect(res.headers.allow).toBe('GET');
  });
});

describe('section 3: every log line of a plan, by one id', () => {
  it('lists the events of the plan in order, with level, time, service and ids', async () => {
    const { app, planId } = await savedAgentPlan();
    const res = await get(app, `/v1/ops/logs?id=${planId}`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const lines = (res.body as { id: string; lines: LogLine[] }).lines;
    expect(lines.map((line) => line.event)).toEqual([
      'plan.requested',
      'run.finished',
      'plan.proposed',
      'plan.places_confirmed',
      'run.finished',
      'plan.draft_ready',
      'run.finished',
      'plan.saved',
    ]);
    for (const line of lines) {
      expect(line).toMatchObject({ service: 'ai-travel-planner-api', planId });
      expect(['info', 'warn', 'error']).toContain(line.level);
      expect(Number.isNaN(Date.parse(line.time))).toBe(false);
    }
    const saved = lines.at(-1);
    expect(saved?.attrs).toMatchObject({ mode: 'agent' });
    expect(typeof saved?.attrs.openToSaveMs).toBe('number');
  });

  it('counts the time of the first agent phase in openToSaveMs', async () => {
    const PROPOSE_MS = 10_000;
    const { app, planId } = await savedAgentPlan(PROPOSE_MS);
    const lines = ((await get(app, `/v1/ops/logs?id=${planId}`)).body as { lines: LogLine[] })
      .lines;
    const requested = lines.find((line) => line.event === 'plan.requested');
    const saved = lines.find((line) => line.event === 'plan.saved');

    expect(saved?.attrs.openedAt).toBe(requested?.time);
    expect(saved?.attrs.openToSaveMs).toBe(PROPOSE_MS);
  });

  it('finds the lines of one run by its run id', async () => {
    const { app, planId } = await savedAgentPlan();
    const trace = (await get(app, `/v1/ops/plans/${planId}/trace`)).body as { runs: RunRecord[] };
    const build = trace.runs.find((run) => run.phase === 'build_schedule');
    const res = await get(app, `/v1/ops/logs?id=${build?.runId ?? ''}`);

    const lines = (res.body as { lines: LogLine[] }).lines;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: 'run.finished', runId: build?.runId });
  });

  it('writes the same lines as JSON on stdout, with no email address and no prompt', async () => {
    const { stdout, an } = await savedAgentPlan();
    const parsed = stdout.map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(parsed.length).toBeGreaterThanOrEqual(8);
    for (const line of parsed) {
      expect(line).toMatchObject({ service: 'ai-travel-planner-api' });
      expect(typeof line.time).toBe('string');
      expect(typeof line.level).toBe('string');
    }
    const all = stdout.join('\n');
    expect(all).not.toContain(AN.email);
    expect(all).not.toContain(an.token);
    expect(all).not.toContain('travel planning assistant');
  });

  it('answers 400 on the parameter id when it is missing', async () => {
    const { app } = makeTestApp();
    const res = await get(app, '/v1/ops/logs');
    expectProblem(res, 'validation');
    expect(JSON.stringify(res.body)).toContain('"id"');
  });
});

describe('section 4: the trace of a plan', () => {
  it('shows each model call, tool call, repair round and validator run with durations', async () => {
    const { app, planId } = await savedAgentPlan();
    const res = await get(app, `/v1/ops/plans/${planId}/trace`);

    expect(res.status).toBe(200);
    const runs = (res.body as { runs: RunRecord[] }).runs;
    expect(runs.map((run) => run.phase)).toEqual(['propose_places', 'build_schedule', 'save']);

    const [propose, build, save] = runs;
    expect(propose?.steps.map((s) => `${s.kind}:${s.name}`)).toEqual([
      'model:deepseek/deepseek-v4.1-flash-1017',
      'tool:search_places',
      'model:deepseek/deepseek-v4.1-flash-1017',
    ]);
    expect(build?.steps.map((s) => `${s.kind}:${s.name}:${String(s.ok)}`)).toEqual([
      'model:deepseek/deepseek-v4.1-flash-1017:true',
      'tool:get_menu:false',
      'tool:get_menu:true',
      'model:deepseek/deepseek-v4.1-flash-1017:true',
      'repair:repair 1:true',
      'model:deepseek/deepseek-v4.1-flash-1017:true',
      'validator:validate_plan:true',
    ]);
    expect(build).toMatchObject({ toolCalls: 2, toolCallsOk: 1, repairRounds: 1, outcome: 'ok' });
    expect(build?.blockedViolations).toBe(1);
    expect(build?.costUsd).toBeCloseTo(0.0005, 10);
    expect(build?.steps[0]?.detail).toMatchObject({
      inputTokens: 100,
      outputTokens: 50,
      costUsd: 0.0002,
      costSource: 'provider',
    });
    for (const step of runs.flatMap((run) => run.steps)) {
      expect(step.durationMs).toBeGreaterThanOrEqual(0);
      expect(Number.isNaN(Date.parse(step.startedAt))).toBe(false);
    }
    expect(save).toMatchObject({ phase: 'save', outcome: 'ok', model: null });
    expect(save?.steps).toEqual([expect.objectContaining({ kind: 'validator', ok: true })]);
  });

  it('records a refused Save as a validator step with the rules that failed', async () => {
    let memberId = '';
    const test = agentApp([
      ...fullScript('placeholder').slice(0, 4),
      () => ({ content: JSON.stringify({ schedule: scheduleFor(memberId) }) }),
    ]);
    const { an, group } = await world(test.app);
    memberId = an.account.id;
    const trip = expectTrip(await createTrip(test.app, an.token, group.id, WINDOW), 201);
    const proposed = expectPlan(await startPlan(test.app, an.token, trip.id, {}), 201);
    expectPlan(await confirmPlaces(test.app, an.token, proposed.id, {}));
    // V3: the fixture matrix needs 20 minutes between two places, and the gap is 0.
    const first = scheduleFor(an.account.id).days[0]?.stops[0];
    const broken = {
      days: [
        {
          date: WINDOW.startDate,
          stops: [first, { placeId: 'ca-phe-den', arrive: '09:00', leave: '10:00', items: [] }],
        },
      ],
    };
    expectProblem(
      await savePlan(test.app, an.token, proposed.id, { schedule: broken }),
      'plan-invalid',
    );
    await test.telemetry.flush();

    const runs = (
      (await get(test.app, `/v1/ops/plans/${proposed.id}/trace`)).body as {
        runs: RunRecord[];
      }
    ).runs;
    const save = runs.find((run) => run.phase === 'save');
    expect(save).toMatchObject({ outcome: 'error', errorCode: 'plan-invalid' });
    expect(save?.blockedViolations).toBeGreaterThan(0);
    expect(save?.steps[0]).toMatchObject({ kind: 'validator', ok: false });
    expect(save?.steps[0]?.detail.rules?.length).toBeGreaterThan(0);
  });

  it('answers 404 for a plan with no run', async () => {
    const { app } = makeTestApp();
    expectProblem(await get(app, '/v1/ops/plans/no-such-plan/trace'), 'not-found');
  });
});

describe('section 5: the dashboard', () => {
  it('counts plans, times, tool structure, repairs, blocked violations and spend', async () => {
    let memberId = '';
    const steps = fullScript('placeholder');
    const test = agentApp(
      [
        ...steps.slice(0, 4),
        () => ({ content: JSON.stringify({ schedule: scheduleFor(memberId) }), costUsd: 0.0001 }),
      ],
      5,
    );
    const { an, group } = await world(test.app);
    memberId = an.account.id;
    const trip = expectTrip(await createTrip(test.app, an.token, group.id, WINDOW), 201);
    const proposed = expectPlan(await startPlan(test.app, an.token, trip.id, {}), 201);
    test.clock.advance(20_000);
    expectPlan(await confirmPlaces(test.app, an.token, proposed.id, {}));
    expectPlan(await savePlan(test.app, an.token, proposed.id, {}));
    await test.telemetry.flush();

    const res = await get(test.app, '/v1/ops/dashboard?hours=6');
    expect(res.status).toBe(200);
    const board = res.body as Record<string, Record<string, unknown>>;
    expect(board.window).toMatchObject({ hours: 6 });
    expect((board.plansPerHour as unknown as { plans: number }[]).length).toBeGreaterThanOrEqual(6);
    expect(
      (board.plansPerHour as unknown as { plans: number }[]).reduce((n, h) => n + h.plans, 0),
    ).toBe(1);
    expect(board.planTimeMs).toMatchObject({ count: 1 });
    expect(board.requestTimeMs).toMatchObject({ count: 2 });
    expect(board.toolCalls).toEqual({ total: 3, correctStructure: 2, share: 2 / 3 });
    expect(board.repairRounds).toEqual({ total: 1, runsWithRepair: 1, agentRuns: 2 });
    expect(board.violationsBlocked).toEqual({ byAgent: 1, atSave: 0 });
    expect(board.limitStops).toEqual({ toolCalls: 0, timeout: 0, repairRounds: 0 });
    expect(board.modelErrors).toEqual({ total: 0, timeouts: 0, byCode: {} });
    expect(board.spend).toMatchObject({ capUsd: 5 });
    expect(board.spend?.totalUsd as number).toBeCloseTo(0.0012, 10);
    expect(board.spend?.perPlanUsd as number).toBeCloseTo(0.0012, 10);
    expect(board.spend?.shareOfCap as number).toBeCloseTo(0.0012 / 5, 10);
    expect(board.saves).toEqual({ agent: 1, manual: 0, rejected: 0 });
    expect(board.slo).toMatchObject({ target: 0.9, thresholdMs: 60_000, windowMinutes: 60 });
  });

  it('answers 400 on the parameter hours outside 1 to 720', async () => {
    const { app } = makeTestApp();
    for (const hours of ['0', '721', 'abc', '1.5']) {
      expectProblem(await get(app, `/v1/ops/dashboard?hours=${hours}`), 'validation');
    }
  });
});

describe('sections 6 and 7: the SLO alert', () => {
  const failure: FakeModelStep = () => {
    throw new ModelClientError('http_error', 'Test provider unavailable', 503);
  };

  async function failedRequests(count: number) {
    const test = agentApp(Array.from({ length: count }, () => failure));
    const { an, group } = await world(test.app);
    const trip = expectTrip(await createTrip(test.app, an.token, group.id, WINDOW), 201);
    for (let i = 0; i < count; i += 1) {
      expectProblem(await startPlan(test.app, an.token, trip.id, {}), 'model-unavailable');
      await test.telemetry.flush();
    }
    return test;
  }

  it('does not fire with fewer than 3 requests in the hour', async () => {
    const { app } = await failedRequests(2);
    const res = await get(app, '/v1/ops/alerts');
    expect((res.body as { alerts: unknown[] }).alerts).toEqual([]);
  });

  it('fires once when the share of good requests falls under 90%, and logs it', async () => {
    const { app, telemetry } = await failedRequests(4);
    const res = await get(app, '/v1/ops/alerts');

    expect(res.status).toBe(200);
    const body = res.body as { slo: Record<string, unknown>; alerts: Record<string, unknown>[] };
    expect(body.slo).toMatchObject({ rule: 'plan-latency-60s', target: 0.9, minRuns: 3 });
    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0]).toMatchObject({
      rule: 'plan-latency-60s',
      resolvedAt: null,
      observed: 0,
      threshold: 0.9,
      windowRuns: 3,
      notified: false,
    });
    const store = telemetry.store as unknown as { logs: LogLine[] };
    const fired = store.logs.filter((line) => line.event === 'alert.fired');
    expect(fired).toHaveLength(1);
    expect(fired[0]?.time).toBe(body.alerts[0]?.firedAt);
    expect(fired[0]?.level).toBe('warn');
  });

  it('records a failed agent run with the error code of the model', async () => {
    const { app } = await failedRequests(1);
    const res = await get(app, '/v1/ops/runs');
    const runs = (res.body as { runs: RunRecord[] }).runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      phase: 'propose_places',
      outcome: 'error',
      errorCode: 'http_error',
      steps: 1,
    });
  });
});
