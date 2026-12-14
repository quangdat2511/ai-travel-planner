import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { loadDataset } from '../../src/data/dataset.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import {
  MAX_DURATION_MS,
  MAX_REPAIR_ROUNDS,
  MAX_TOOL_CALLS,
  ModelPlanAgent,
  type PlanAgentRunLog,
} from '../../src/plans/agent.js';
import { catalogOf } from '../../src/plans/catalog.js';
import { FakeModelClient, type FakeModelStep } from '../../src/plans/model-client.js';
import type { SpendingLimits } from '../../src/plans/spending.js';
import type { ToolDeps } from '../../src/plans/tools.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { DATA_DIR } from '../support/plan-fixtures.js';

const dataset = await loadDataset(DATA_DIR);
const TEST_CATALOG = catalogOf(dataset);

async function makeWorld() {
  const accounts = new InMemoryAccountRepository();
  await accounts.create({
    id: 'u-an',
    email: 'an@example.com',
    displayName: 'An Nguyen',
    passwordHash: 'hash',
    role: 'traveler',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  await accounts.setInterests('u-an', ['cafe', 'history']);

  await accounts.create({
    id: 'u-binh',
    email: 'binh@example.com',
    displayName: 'Binh Tran',
    passwordHash: 'hash',
    role: 'traveler',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  await accounts.setInterests('u-binh', ['street_food']);

  const userPlaces = new InMemoryUserPlaceRepository();
  const groups = new InMemoryGroupRepository({
    'g-1': ['u-an', 'u-binh'],
  });
  const places = new InMemoryPlaceRepository(dataset.places);
  const toolDeps: Omit<ToolDeps, 'catalog' | 'forecast' | 'now'> = {
    accounts,
    userPlaces,
    groups,
    places,
    menuOf: dataset.menuOf,
  };
  return { toolDeps };
}

const TRIP = {
  id: 'trip-1',
  groupId: 'g-1',
  title: 'Saigon Weekend',
  startDate: '2026-12-12',
  endDate: '2026-12-13',
};

const TEST_SPENDING: SpendingLimits = {
  kind: 'group',
  totalVnd: 5_000_000,
  capsVnd: { 'u-an': 2_500_000, 'u-binh': 2_500_000 },
};

const openPlaces = dataset.places.filter((p) => p.openingHours !== null && p.menuItemCount > 0);
const PLACE_A = openPlaces[0];
const PLACE_B = openPlaces[1];
if (!PLACE_A || !PLACE_B) {
  throw new Error('Dataset must have at least two open places with menu items.');
}
const ITEM_A = dataset.menuOf(PLACE_A.id)[0];
const ITEM_B = dataset.menuOf(PLACE_B.id)[0];
if (!ITEM_A || !ITEM_B) {
  throw new Error('Fixture places must each have at least one menu item.');
}

const VALID_SCHEDULE = {
  days: [
    {
      date: '2026-12-12',
      stops: [
        {
          placeId: PLACE_A.id,
          arrive: '09:00',
          leave: '10:00',
          items: [{ memberId: 'u-an', itemId: ITEM_A.itemId }],
        },
        {
          placeId: PLACE_B.id,
          arrive: '14:00',
          leave: '15:00',
          items: [{ memberId: 'u-an', itemId: ITEM_B.itemId }],
        },
      ],
    },
  ],
};

// Schedule with an invalid placeId (V1 violation) to reliably trigger repair rounds
const INVALID_SCHEDULE = {
  days: [
    {
      date: '2026-12-12',
      stops: [
        {
          placeId: 'non-existent-place',
          arrive: '09:00',
          leave: '10:00',
          items: [],
        },
      ],
    },
  ],
};

describe('ModelPlanAgent limits (fake model, zero network)', () => {
  it('stops after 2 repair rounds and never runs a 3rd repair round', async () => {
    const current = new Date('2026-12-10T09:00:00+07:00').getTime();
    const now = () => new Date(current);

    // Initial draft (round 0) + 2 repair rounds (round 1, round 2) — all invalid.
    // A 4th step is provided to prove it is NEVER called.
    const steps: FakeModelStep[] = [
      { content: JSON.stringify({ schedule: INVALID_SCHEDULE }) },
      { content: JSON.stringify({ schedule: INVALID_SCHEDULE }) },
      { content: JSON.stringify({ schedule: INVALID_SCHEDULE }) },
      { content: JSON.stringify({ schedule: VALID_SCHEDULE }) },
    ];
    const modelClient = new FakeModelClient(steps);
    const logs: PlanAgentRunLog[] = [];
    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({
      modelClient,
      toolDeps,
      now,
      onRunLog: (log) => logs.push(log),
    });

    const result = await agent.buildSchedule({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Morning coffee',
      keptPlaceIds: [PLACE_A.id, PLACE_B.id],
      pinnedPlaceIds: [PLACE_A.id],
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    expect(MAX_REPAIR_ROUNDS).toBe(2);
    // 1 initial attempt + 2 repairs = 3 model calls max; 4th step (3rd repair) must not run.
    expect(modelClient.calls).toHaveLength(3);
    expect(result.schedule.days.length).toBeGreaterThanOrEqual(1);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.some((w) => /repair/i.test(w))).toBe(true);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.repairRounds).toBe(2);
    expect(logs[0]?.limitReached).toBe('repair_rounds');
  });

  it('stops before executing the 13th tool call and returns best draft with warning', async () => {
    const current = new Date('2026-12-10T09:00:00+07:00').getTime();
    const now = () => new Date(current);

    const makeBatch = (start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `tc-${start + idx}`,
        name: 'get_profile',
        arguments: '{}',
      }));

    const modelClient = new FakeModelClient([
      { toolCalls: makeBatch(1, 5) },
      { toolCalls: makeBatch(6, 5) },
      { toolCalls: makeBatch(11, 3) }, // 11th, 12th run; 13th must NOT run
      { content: JSON.stringify({ schedule: VALID_SCHEDULE }) },
    ]);

    const logs: PlanAgentRunLog[] = [];
    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({
      modelClient,
      toolDeps,
      now,
      onRunLog: (log) => logs.push(log),
    });

    const result = await agent.buildSchedule({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Cafe and food',
      keptPlaceIds: [PLACE_A.id, PLACE_B.id],
      pinnedPlaceIds: [PLACE_A.id],
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    expect(MAX_TOOL_CALLS).toBe(12);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.toolCalls).toHaveLength(12);
    expect(logs[0]?.limitReached).toBe('tool_calls');
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.some((w) => /12|tool/i.test(w))).toBe(true);
    const stopPlaceIds = result.schedule.days.flatMap((d) => d.stops.map((s) => s.placeId));
    expect(stopPlaceIds).toContain(PLACE_A.id);
  });

  it('stops when elapsed time exceeds 90 seconds using fake clock', async () => {
    let current = new Date('2026-12-10T09:00:00+07:00').getTime();
    const now = () => new Date(current);

    const modelClient = new FakeModelClient([
      () => {
        current += 91_000;
        return {
          toolCalls: [{ id: 'tc-1', name: 'get_profile', arguments: '{}' }],
        };
      },
      { content: JSON.stringify({ schedule: VALID_SCHEDULE }) },
    ]);

    const logs: PlanAgentRunLog[] = [];
    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({
      modelClient,
      toolDeps,
      now,
      onRunLog: (log) => logs.push(log),
    });

    const result = await agent.buildSchedule({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Quick trip',
      keptPlaceIds: [PLACE_A.id, PLACE_B.id],
      pinnedPlaceIds: [PLACE_A.id],
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    expect(MAX_DURATION_MS).toBe(90_000);
    expect(modelClient.calls).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.limitReached).toBe('timeout');
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.some((w) => /90|time/i.test(w))).toBe(true);
  });
});

describe('ModelPlanAgent step 1, step 2, invariants, and run log', () => {
  it('step 1 uses only the first 3 tools and proposes 8-12 places without PII in prompts', async () => {
    const now = () => new Date('2026-12-10T09:00:00+07:00');
    const candidateIds = openPlaces.slice(0, 8).map((p) => p.id);

    const modelClient = new FakeModelClient([
      {
        toolCalls: [
          { id: 'tc-1', name: 'get_profile', arguments: '{}' },
          { id: 'tc-2', name: 'search_places', arguments: '{"limit":10}' },
          { id: 'tc-3', name: 'get_menu', arguments: `{"placeId":"${candidateIds[0] ?? ''}"}` },
        ],
      },
      {
        content: JSON.stringify({
          places: candidateIds.map((placeId, i) => ({
            placeId,
            score: 9 - (i % 3),
            reason: `Matches interest (${placeId}).`,
          })),
          dayFrame: 'Morning cafe, afternoon sightseeing, evening street food',
        }),
      },
    ]);

    const logs: PlanAgentRunLog[] = [];
    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({
      modelClient,
      toolDeps,
      now,
      onRunLog: (log) => logs.push(log),
    });

    const out = await agent.proposePlaces({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Street food and coffee',
      memberInterests: ['cafe', 'street_food'],
      catalog: TEST_CATALOG,
    });

    expect(out.places.length).toBeGreaterThanOrEqual(8);
    expect(out.places.length).toBeLessThanOrEqual(12);
    expect(out.dayFrame).toBe('Morning cafe, afternoon sightseeing, evening street food');
    expect(out.warnings).toEqual([]);

    const toolNames = (modelClient.calls[0]?.tools ?? []).map((t) => t.name);
    expect(toolNames).toEqual(['get_profile', 'search_places', 'get_menu']);

    const serializedPrompts = JSON.stringify(logs[0]?.prompts ?? []);
    expect(serializedPrompts).not.toContain('an@example.com');
    expect(serializedPrompts).not.toContain('An Nguyen');
    expect(serializedPrompts).not.toContain('binh@example.com');
    expect(serializedPrompts).not.toContain('Binh Tran');
  });

  it('step 2 enforces pinned and removed places in code and ignores model money fields', async () => {
    const now = () => new Date('2026-12-10T09:00:00+07:00');

    // Model tries to: (1) include removed place PLACE_B, (2) omit pinned place PLACE_A,
    // and (3) inject a bogus 'totalVnd' field.
    const rogueSchedule = {
      days: [
        {
          date: '2026-12-12',
          stops: [
            {
              placeId: PLACE_B.id,
              arrive: '14:00',
              leave: '15:00',
              items: [{ memberId: 'u-an', itemId: ITEM_B.itemId }],
            },
          ],
        },
      ],
      totalVnd: 1,
    };

    const repairedSchedule = {
      days: [
        {
          date: '2026-12-12',
          stops: [
            {
              placeId: PLACE_A.id,
              arrive: '09:00',
              leave: '10:00',
              items: [{ memberId: 'u-an', itemId: ITEM_A.itemId }],
            },
          ],
        },
      ],
      totalVnd: 999,
    };

    const modelClient = new FakeModelClient([
      { content: JSON.stringify({ schedule: rogueSchedule }) },
      { content: JSON.stringify({ schedule: repairedSchedule }) },
    ]);

    const logs: PlanAgentRunLog[] = [];
    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({
      modelClient,
      toolDeps,
      now,
      onRunLog: (log) => logs.push(log),
    });

    const result = await agent.buildSchedule({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Pinned place only',
      keptPlaceIds: [PLACE_A.id],
      pinnedPlaceIds: [PLACE_A.id],
      removedPlaceIds: [PLACE_B.id],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    const stopPlaceIds = result.schedule.days.flatMap((d) => d.stops.map((s) => s.placeId));
    expect(stopPlaceIds).toContain(PLACE_A.id);
    expect(stopPlaceIds).not.toContain(PLACE_B.id);
    expect((result.schedule as unknown as Record<string, unknown>).totalVnd).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(logs[0]?.repairRounds).toBe(1);
    expect(logs[0]?.blockedViolations.length).toBeGreaterThan(0);
  });

  it('FakePlanAgent.buildSchedule produces a valid multi-day schedule without V2/V3 overlaps', async () => {
    const { validatePlan } = await import('../../src/plans/validator.js');
    const { FakePlanAgent } = await import('../../src/plans/agent.js');
    const agent = new FakePlanAgent(new InMemoryPlaceRepository(dataset.places));

    // Pick 4 real places including museums that close at 17:00 and have lunch breaks
    const kept = ['p126', 'p002', 'p004', 'p005'].filter(
      (id) => TEST_CATALOG.place(id) !== undefined,
    );
    const out = await agent.buildSchedule({
      trip: {
        id: 't-2day',
        groupId: 'g-1',
        title: 'Weekend',
        startDate: '2026-12-19',
        endDate: '2026-12-20',
      },
      userId: 'u-an',
      prompt: 'Cafe and museum',
      keptPlaceIds: kept,
      pinnedPlaceIds: kept.slice(0, 1),
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    expect(out.schedule.days).toHaveLength(2);
    const validation = validatePlan(out.schedule, {
      catalog: TEST_CATALOG,
      spending: TEST_SPENDING,
      forecast: null,
    });
    expect(validation.violations).toEqual([]);
  });

  it('recovers model schedule on 12-call limit via non-tool finalization instead of falling back', async () => {
    const now = () => new Date('2026-12-10T09:00:00+07:00');
    const batch12 = Array.from({ length: 13 }, (_, i) => ({
      id: `tc-${i + 1}`,
      name: 'get_profile',
      arguments: '{}',
    }));

    const modelSchedule = {
      days: [
        {
          date: TRIP.startDate,
          stops: [{ placeId: PLACE_A.id, arrive: '09:00', leave: '10:30', items: [] }],
        },
        {
          date: TRIP.endDate,
          stops: [{ placeId: PLACE_B.id, arrive: '10:00', leave: '11:30', items: [] }],
        },
      ],
    };

    const modelClient = new FakeModelClient([
      { toolCalls: batch12 },
      { content: JSON.stringify({ schedule: modelSchedule }) },
    ]);

    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({ modelClient, toolDeps, now });

    const result = await agent.buildSchedule({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Two days',
      keptPlaceIds: [PLACE_A.id, PLACE_B.id],
      pinnedPlaceIds: [PLACE_A.id],
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    expect(result.schedule.days).toHaveLength(2);
    expect(result.schedule.days[1]?.stops[0]?.placeId).toBe(PLACE_B.id);
  });

  it('FakePlanAgent.proposePlaces prioritizes prompt keywords such as shopping malls', async () => {
    const { FakePlanAgent } = await import('../../src/plans/agent.js');
    const agent = new FakePlanAgent(new InMemoryPlaceRepository(dataset.places));

    const out = await agent.proposePlaces({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Ưu tiên trung tâm thương mại',
      memberInterests: ['history', 'culture'],
      catalog: TEST_CATALOG,
    });

    const types = out.places.map((p) => TEST_CATALOG.place(p.placeId)?.type);
    expect(types.slice(0, 5).every((t) => t === 'shopping_mall')).toBe(true);
  });

  it('recovers proposePlaces via non-tool finalization when 12-call limit is reached', async () => {
    const now = () => new Date('2026-12-10T09:00:00+07:00');
    const candidateIds = openPlaces.slice(0, 8).map((p) => p.id);
    const batch12 = Array.from({ length: 13 }, (_, i) => ({
      id: `tc-${i + 1}`,
      name: 'search_places',
      arguments: '{"limit":8}',
    }));

    const modelClient = new FakeModelClient([
      { toolCalls: batch12 },
      {
        content: JSON.stringify({
          places: candidateIds.map((placeId) => ({
            placeId,
            score: 8,
            reason: `Matches prompt (${placeId}).`,
          })),
          dayFrame: 'Recovered day frame',
        }),
      },
    ]);

    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({ modelClient, toolDeps, now });

    const out = await agent.proposePlaces({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Ưu tiên trung tâm thương mại',
      memberInterests: ['shopping'],
      catalog: TEST_CATALOG,
    });

    expect(out.places.map((p) => p.placeId)).toEqual(candidateIds);
    expect(out.dayFrame).toBe('Recovered day frame');
  });
});
