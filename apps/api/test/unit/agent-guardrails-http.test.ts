import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { ModelPlanAgent, type PlanAgentRunLog } from '../../src/plans/agent.js';
import {
  FakeModelClient,
  ModelClientError,
  type FakeModelStep,
} from '../../src/plans/model-client.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { makeTestApp } from '../support/app.js';
import { expectProblem } from '../support/contract.js';
import { PLACES } from '../support/fixtures.js';
import { world } from '../support/groups-contract.js';
import {
  confirmPlaces,
  createTrip,
  expectPlan,
  expectTrip,
  getPlan,
  savePlan,
  startPlan,
} from '../support/plans-contract.js';

async function startTripWithFakeSchedule() {
  const modelClient = new FakeModelClient([
    () => ({ content: JSON.stringify({ schedule: { ...schedule, totalVnd: 1 } }) }),
  ]);
  const agent = new ModelPlanAgent({
    modelClient,
    toolDeps: {
      accounts: new InMemoryAccountRepository(),
      groups: new InMemoryGroupRepository(),
      userPlaces: new InMemoryUserPlaceRepository(),
      places: new InMemoryPlaceRepository(PLACES),
      menuOf: () => [],
    },
  });
  const { app } = makeTestApp({
    planAgentFactory: (fallback) => ({
      proposePlaces: (input) => fallback.proposePlaces(input),
      buildSchedule: (input) => agent.buildSchedule(input),
    }),
  });
  const { an, group } = await world(app);
  const trip = expectTrip(
    await createTrip(app, an.token, group.id, {
      title: 'Weekend breakfast',
      startDate: '2026-12-12',
      endDate: '2026-12-13',
    }),
    201,
  );
  const schedule = {
    days: [
      {
        date: trip.startDate,
        stops: [
          {
            placeId: 'banh-mi-anh',
            arrive: '08:00',
            leave: '09:00',
            items: [{ memberId: an.account.id, itemId: 'banh-mi-anh-item' }],
          },
        ],
      },
    ],
  };
  const proposed = expectPlan(
    await startPlan(app, an.token, trip.id, { prompt: 'Breakfast' }),
    201,
  );
  return { app, an, proposed, schedule, modelClient };
}

describe('planning HTTP guardrails with a fake model', () => {
  it('returns catalog prices in the draft even when the model claims a different total', async () => {
    const { app, an, proposed, schedule, modelClient } = await startTripWithFakeSchedule();
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));

    expect(modelClient.calls).toHaveLength(1);
    expect(draft.schedule).toEqual(schedule);
    expect(draft.warnings).toEqual([]);
    expect(draft.cost).toMatchObject({
      totalVnd: 40_000,
      stops: [{ placeId: 'banh-mi-anh', totalVnd: 40_000 }],
    });
    expect(draft.cost?.perMember).toContainEqual({ memberId: an.account.id, totalVnd: 40_000 });
  });

  it('requires place confirmation before building or accepting a schedule at Save', async () => {
    const { app, an, proposed, schedule, modelClient } = await startTripWithFakeSchedule();
    expect(proposed.schedule).toBeNull();
    expect(modelClient.calls).toHaveLength(0);

    expectProblem(await savePlan(app, an.token, proposed.id, { schedule }), 'invalid-plan-state');
    expect(expectPlan(await getPlan(app, an.token, proposed.id))).toEqual(proposed);

    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    expect(modelClient.calls).toHaveLength(1);
    expect(draft.status).toBe('draft');
    expect(draft.schedule).toEqual(schedule);
  });
});

const WINDOW = { title: 'Museum weekend', startDate: '2026-12-12', endDate: '2026-12-13' };
const PROPOSAL_REPLY = {
  content: JSON.stringify({
    places: PLACES.slice(0, 8).map(({ id }) => ({ placeId: id, reason: 'Matches interests' })),
    dayFrame: 'Start with breakfast',
  }),
};
const SCHEDULE = {
  days: [
    {
      date: WINDOW.startDate,
      stops: [{ placeId: 'banh-mi-anh', arrive: '08:00', leave: '09:00', items: [] }],
    },
  ],
};
const SCHEDULE_REPLY = { content: JSON.stringify({ schedule: SCHEDULE }) };

function menuCalls(prefix: string, count: number): FakeModelStep {
  return {
    toolCalls: Array.from({ length: count }, (_, index) => ({
      id: `${prefix}-${index}`,
      name: 'get_menu',
      arguments: '{"placeId":"banh-mi-anh"}',
    })),
  };
}

async function planningFlow(script: (advance: (ms: number) => void) => FakeModelStep[]) {
  let now = Date.parse('2026-11-28T07:00:00Z');
  const advance = (ms: number) => {
    now += ms;
  };
  const modelClient = new FakeModelClient(script(advance));
  const logs: PlanAgentRunLog[] = [];
  const agent = new ModelPlanAgent({
    modelClient,
    now: () => new Date(now),
    onRunLog: (log) => logs.push(log),
    toolDeps: {
      accounts: new InMemoryAccountRepository(),
      groups: new InMemoryGroupRepository(),
      userPlaces: new InMemoryUserPlaceRepository(),
      places: new InMemoryPlaceRepository(PLACES),
      menuOf: () => [],
    },
  });
  const { app } = makeTestApp({ planAgentFactory: () => agent });
  const { an, group } = await world(app);
  const trip = expectTrip(await createTrip(app, an.token, group.id, WINDOW), 201);
  const propose = async () => expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
  const requestConfirmation = (id: string) => confirmPlaces(app, an.token, id, {});
  const confirm = async (id: string) => expectPlan(await requestConfirmation(id));
  return { propose, requestConfirmation, confirm, advance, logs, modelClient };
}

describe('budget shared by place proposal and schedule generation', () => {
  it('executes only the remaining tool calls after place confirmation', async () => {
    const { propose, confirm, logs } = await planningFlow(() => [
      menuCalls('proposal', 8),
      PROPOSAL_REPLY,
      menuCalls('schedule', 7),
      SCHEDULE_REPLY,
    ]);
    const draft = await confirm((await propose()).id);

    expect(logs.map((log) => log.toolCalls.length)).toEqual([8, 4]);
    expect(logs[1]?.limitReached).toBe('tool_calls');
    expect(draft.schedule).toEqual(SCHEDULE);
    expect(draft.warnings.join(' ')).toContain('12 tool calls');
  });

  it('spends no more repair rounds after proposal used both of them', async () => {
    const malformed = { content: 'broken JSON' };
    const { propose, confirm, logs, modelClient } = await planningFlow(() => [
      malformed,
      malformed,
      PROPOSAL_REPLY,
      malformed,
      SCHEDULE_REPLY,
    ]);
    const draft = await confirm((await propose()).id);

    expect(logs.map((log) => log.repairRounds)).toEqual([2, 0]);
    expect(modelClient.calls).toHaveLength(4);
    expect(draft.warnings.join(' ')).toContain('2 repair rounds');
  });

  it('carries consumed tool calls forward after a failed confirmation', async () => {
    const flow = await planningFlow(() => [
      menuCalls('proposal', 8),
      PROPOSAL_REPLY,
      menuCalls('failed-confirmation', 2),
      () => {
        throw new ModelClientError('http_error', 'Test provider unavailable', 502);
      },
      menuCalls('retried-confirmation', 3),
      SCHEDULE_REPLY,
    ]);
    const proposed = await flow.propose();
    expectProblem(await flow.requestConfirmation(proposed.id), 'model-unavailable');

    const draft = await flow.confirm(proposed.id);
    expect(flow.logs[1]?.toolCalls).toHaveLength(2);
    expect(draft.warnings.join(' ')).toContain('12 tool calls');
  });

  it('uses remaining agent time and excludes the wait for human confirmation', async () => {
    const flow = await planningFlow((advance) => [
      () => {
        advance(60_000);
        return PROPOSAL_REPLY;
      },
      () => {
        advance(31_000);
        return SCHEDULE_REPLY;
      },
    ]);
    const proposed = await flow.propose();
    flow.advance(300_000);
    const draft = await flow.confirm(proposed.id);

    expect(flow.modelClient.calls[1]?.timeoutMs).toBe(30_000);
    expect(flow.logs[1]?.limitReached).toBe('timeout');
    expect(draft.warnings.join(' ')).toContain('90-second time limit');
    expect(draft.schedule).not.toEqual(SCHEDULE);
  });

  it('discards a proposal finalization reply at the deadline', async () => {
    const { propose, logs, modelClient } = await planningFlow((advance) => [
      menuCalls('proposal', 13),
      () => {
        advance(90_000);
        return PROPOSAL_REPLY;
      },
    ]);
    const proposed = await propose();

    expect(modelClient.calls).toHaveLength(2);
    expect(logs[0]?.limitReached).toBe('timeout');
    expect(proposed.warnings.join(' ')).toContain('90-second time limit');
    expect(proposed.dayFrame).not.toBe('Start with breakfast');
  });

  it('discards a schedule finalization reply received after the deadline', async () => {
    const { propose, confirm, logs, modelClient } = await planningFlow((advance) => [
      PROPOSAL_REPLY,
      menuCalls('schedule', 13),
      () => {
        advance(91_000);
        return SCHEDULE_REPLY;
      },
    ]);
    const draft = await confirm((await propose()).id);

    expect(modelClient.calls).toHaveLength(3);
    expect(logs[1]?.limitReached).toBe('timeout');
    expect(draft.warnings.join(' ')).toContain('90-second time limit');
    expect(draft.schedule).not.toEqual(SCHEDULE);
  });
});
