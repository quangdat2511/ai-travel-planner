import { describe, expect, it, vi } from 'vitest';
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
import { catalogOf, type PlanCatalog } from '../../src/plans/catalog.js';
import { computeCost } from '../../src/plans/cost.js';
import {
  FakeModelClient,
  type FakeModelStep,
  type ModelGenerateRequest,
} from '../../src/plans/model-client.js';
import type { Plan } from '../../src/plans/schedule.js';
import type { SpendingLimits } from '../../src/plans/spending.js';
import type { ToolDeps } from '../../src/plans/tools.js';
import * as validator from '../../src/plans/validator.js';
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

const MUSEUM_STOP = { placeId: 'p001', arrive: '09:00', leave: '10:00', items: [] };
const MUSEUM_SCHEDULE = { days: [{ date: TRIP.startDate, stops: [MUSEUM_STOP] }] };

async function runGuardrailSchedule(steps: FakeModelStep[]) {
  const { toolDeps } = await makeWorld();
  const modelClient = new FakeModelClient(steps);
  return new ModelPlanAgent({
    modelClient,
    toolDeps,
    now: () => new Date('2026-12-10T09:00:00+07:00'),
  }).buildSchedule({
    trip: TRIP,
    userId: 'u-an',
    prompt: 'History and street food',
    keptPlaceIds: ['p001'],
    pinnedPlaceIds: ['p001'],
    removedPlaceIds: [],
    spending: TEST_SPENDING,
    catalog: TEST_CATALOG,
    forecast: null,
  });
}

function toolReply(request: ModelGenerateRequest, id: string): unknown {
  const reply = request.messages.find((m) => m.role === 'tool' && m.toolCallId === id);
  expect(reply?.content).toBeTypeOf('string');
  return JSON.parse(reply?.content ?? 'null') as unknown;
}

function expectNoAccountPii(transcript: string): void {
  for (const privateValue of ['An Nguyen', 'an@example.com', 'Binh Tran', 'binh@example.com']) {
    expect(transcript).not.toContain(privateValue);
  }
}

describe('ModelPlanAgent guardrails (fake model, zero network)', () => {
  const validReply = { content: JSON.stringify({ schedule: MUSEUM_SCHEDULE }) };

  it.each([
    {
      label: 'broken JSON in tool arguments',
      name: 'get_menu',
      args: '{"placeId":',
      error: { code: 'invalid_arguments', message: 'Arguments must be valid JSON.' },
    },
    {
      label: 'an unknown tool',
      name: 'made_up_tool',
      args: '{}',
      error: { code: 'unknown_tool' },
    },
    {
      label: 'a menu call missing both placeId and placeIds',
      name: 'get_menu',
      args: '{}',
      error: { code: 'invalid_arguments', issues: [{ path: 'placeId' }] },
    },
  ])('returns a structured tool error for $label and lets the model recover', async (testCase) => {
    const result = await runGuardrailSchedule([
      {
        toolCalls: [{ id: 'bad-call', name: testCase.name, arguments: testCase.args }],
      },
      (request) => {
        expect(toolReply(request, 'bad-call')).toMatchObject({ ok: false, error: testCase.error });
        return validReply;
      },
    ]);
    expect(result).toEqual({ schedule: MUSEUM_SCHEDULE, warnings: [] });
  });

  it.each([
    {
      label: 'malformed model JSON',
      content: '{"schedule":',
      error: 'Model response is not a JSON object.',
    },
    {
      label: 'a model schedule rejected by Zod',
      content: JSON.stringify({
        schedule: {
          days: [
            {
              date: TRIP.startDate,
              stops: [{ ...MUSEUM_STOP, unsupportedField: 'extra' }],
            },
          ],
        },
      }),
      error: 'days.0.stops.0',
    },
  ])('repairs $label before the backend validator sees a schedule', async ({ content, error }) => {
    const validate = vi.spyOn(validator, 'validatePlan');
    try {
      const result = await runGuardrailSchedule([
        { content },
        (request) => {
          expect(validate).not.toHaveBeenCalled();
          expect(request.messages.at(-1)?.content).toContain(`Schedule schema error: ${error}`);
          return validReply;
        },
      ]);
      expect(validate).toHaveBeenCalledExactlyOnceWith(MUSEUM_SCHEDULE, {
        catalog: TEST_CATALOG,
        forecast: null,
        spending: TEST_SPENDING,
      });
      expect(result).toEqual({ schedule: MUSEUM_SCHEDULE, warnings: [] });
    } finally {
      validate.mockRestore();
    }
  });

  it('sends place and interest data without account names or emails on any model turn', async () => {
    const transcripts: string[] = [];
    const result = await runGuardrailSchedule([
      (request) => {
        transcripts.push(JSON.stringify(request.messages));
        return {
          toolCalls: [
            { id: 'profile', name: 'get_profile', arguments: '{}' },
            { id: 'menu', name: 'get_menu', arguments: '{"placeId":"p001"}' },
          ],
        };
      },
      (request) => {
        transcripts.push(JSON.stringify(request.messages));
        expect(toolReply(request, 'profile')).toMatchObject({
          ok: true,
          data: { mode: 'group', combinedInterests: ['cafe', 'history', 'street_food'] },
        });
        expect(toolReply(request, 'menu')).toMatchObject({ ok: true, data: { placeId: 'p001' } });
        return validReply;
      },
    ]);
    expect(result).toEqual({ schedule: MUSEUM_SCHEDULE, warnings: [] });
    expect(transcripts).toHaveLength(2);
    for (const transcript of transcripts) {
      expectNoAccountPii(transcript);
    }
  });

  it('exposes only the planning tools and cannot retrieve promotional posts', async () => {
    const result = await runGuardrailSchedule([
      (request) => {
        expect(request.tools?.map((tool) => tool.name).sort()).toEqual([
          'compute_cost',
          'get_menu',
          'get_profile',
          'get_travel_time',
          'get_weather',
          'search_places',
          'validate_plan',
        ]);
        return {
          toolCalls: [
            { id: 'posts', name: 'search_promotional_posts', arguments: '{}' },
            { id: 'places', name: 'search_places', arguments: '{"q":"War Remnants Museum"}' },
          ],
        };
      },
      (request) => {
        expect(toolReply(request, 'posts')).toMatchObject({
          ok: false,
          error: { code: 'unknown_tool' },
        });
        expect(toolReply(request, 'places')).toMatchObject({
          ok: true,
          data: { places: [{ id: 'p001', nameEn: 'War Remnants Museum' }] },
        });
        return validReply;
      },
    ]);
    expect(result).toEqual({ schedule: MUSEUM_SCHEDULE, warnings: [] });
  });
});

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

  // docs/postmortem/2026-12-15-eval-unanswered-tool-calls.md: a strict provider answers HTTP 400
  // when an assistant tool call has no tool message. The eval runner had this fault, and so did
  // the web agent.
  it('answers every tool call that it keeps in the conversation after the 12-call limit', async () => {
    const current = new Date('2026-12-10T09:00:00+07:00').getTime();
    const makeBatch = (start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `tc-${String(start + idx)}`,
        name: 'get_profile',
        arguments: '{}',
      }));
    const modelClient = new FakeModelClient([
      { toolCalls: makeBatch(1, 5) },
      { toolCalls: makeBatch(6, 5) },
      { toolCalls: makeBatch(11, 3) },
      { content: JSON.stringify({ schedule: VALID_SCHEDULE }) },
    ]);
    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({ modelClient, toolDeps, now: () => new Date(current) });

    await agent.buildSchedule({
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

    const recovery = modelClient.calls.at(-1)?.messages ?? [];
    const asked = recovery.flatMap((m) => (m.role === 'assistant' ? (m.toolCalls ?? []) : []));
    const answered = recovery.flatMap((m) => (m.role === 'tool' ? [m.toolCallId] : []));
    expect(modelClient.calls).toHaveLength(4);
    expect(asked.map((call) => call.id)).toEqual(answered);
    expect(answered).toHaveLength(12);
    expect(answered).not.toContain('tc-13');
  });

  it('stops when elapsed time exceeds 90 seconds using fake clock', async () => {
    let current = new Date('2026-12-10T09:00:00+07:00').getTime();
    const now = () => new Date(current);

    const modelClient = new FakeModelClient([
      () => {
        current += 91_000;
        return { content: JSON.stringify({ schedule: MUSEUM_SCHEDULE }) };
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
    expect(result.schedule).not.toEqual(MUSEUM_SCHEDULE);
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
      (request) => {
        expect(toolReply(request, 'tc-1')).toMatchObject({
          ok: true,
          data: { combinedInterests: ['cafe', 'history', 'street_food'] },
        });
        expectNoAccountPii(JSON.stringify(request.messages));
        return {
          content: JSON.stringify({
            places: candidateIds.map((placeId, i) => ({
              placeId,
              score: 9 - (i % 3),
              reason: `Matches interest (${placeId}).`,
            })),
            dayFrame: 'Morning cafe, afternoon sightseeing, evening street food',
          }),
        };
      },
    ]);

    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({
      modelClient,
      toolDeps,
      now,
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
    expect(out.places.map((p) => p.score)).toEqual(candidateIds.map((_, i) => 9 - (i % 3)));
    expect(out.dayFrame).toBe('Morning cafe, afternoon sightseeing, evening street food');
    expect(out.warnings).toEqual([]);

    const toolNames = (modelClient.calls[0]?.tools ?? []).map((t) => t.name);
    expect(toolNames).toEqual(['get_profile', 'search_places', 'get_menu']);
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
    expect(out.schedule.days.map((d) => d.date)).toEqual(['2026-12-19', '2026-12-20']);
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
    expect(out.places.every((p) => p.score === 8)).toBe(true);
    expect(out.dayFrame).toBe('Recovered day frame');
  });

  it('preserves valid optional scores and omits score when absent in proposePlaces', async () => {
    const now = () => new Date('2026-12-10T09:00:00+07:00');
    const candidateIds = openPlaces.slice(0, 8).map((p) => p.id);
    const modelClient = new FakeModelClient([
      {
        content: JSON.stringify({
          places: candidateIds.map((placeId, i) => ({
            placeId,
            reason: `Candidate #${String(i + 1)}.`,
            ...(i === 0 ? { score: 0 } : i === 1 ? { score: 8.5 } : i === 2 ? { score: 10 } : {}),
          })),
          dayFrame: 'Mixed scores',
        }),
      },
    ]);

    const { toolDeps } = await makeWorld();
    const agent = new ModelPlanAgent({ modelClient, toolDeps, now });

    const out = await agent.proposePlaces({
      trip: TRIP,
      userId: 'u-an',
      prompt: 'History and coffee',
      memberInterests: ['history', 'cafe'],
      catalog: TEST_CATALOG,
    });

    expect(out.places[0]?.score).toBe(0);
    expect(out.places[1]?.score).toBe(8.5);
    expect(out.places[2]?.score).toBe(10);
    expect(out.places[3]?.score).toBeUndefined();
    expect(Object.hasOwn(out.places[3] ?? {}, 'score')).toBe(false);
  });

  it('FakePlanAgent.buildSchedule places overnight nightlife venues without V2 violations or 0-stop fallback', async () => {
    const { validatePlan } = await import('../../src/plans/validator.js');
    const { FakePlanAgent } = await import('../../src/plans/agent.js');
    const agent = new FakePlanAgent(new InMemoryPlaceRepository(dataset.places));

    // Real overnight places from data/places.json:
    // p144 (19:00-02:00), p145 (17:30-01:30), p098 (14:00-02:00), p099 (14:00-02:00)
    const overnightIds = ['p144', 'p145', 'p098', 'p099'].filter(
      (id) => TEST_CATALOG.place(id) !== undefined,
    );
    expect(overnightIds.length).toBeGreaterThanOrEqual(2);

    const out = await agent.buildSchedule({
      trip: {
        id: 't-night',
        groupId: 'g-1',
        title: 'Nightlife Saigon',
        startDate: '2026-12-19',
        endDate: '2026-12-20',
      },
      userId: 'u-an',
      prompt: 'Nightlife and street food',
      keptPlaceIds: overnightIds,
      pinnedPlaceIds: [],
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: TEST_CATALOG,
      forecast: null,
    });

    const totalStops = out.schedule.days.reduce((sum, d) => sum + d.stops.length, 0);
    expect(totalStops).toBeGreaterThanOrEqual(2);
    const placedIds = out.schedule.days.flatMap((d) => d.stops.map((s) => s.placeId));
    expect(placedIds).toContain('p144');

    const validation = validatePlan(out.schedule, {
      catalog: TEST_CATALOG,
      spending: TEST_SPENDING,
      forecast: null,
    });
    expect(validation.violations).toEqual([]);
  });

  it('FakePlanAgent.buildSchedule derives a valid overnight stop when no preset slot fits', async () => {
    const { validatePlan } = await import('../../src/plans/validator.js');
    const { FakePlanAgent } = await import('../../src/plans/agent.js');

    const lateNightPlace = {
      ...PLACE_A,
      id: 'p-late',
      name: 'Late Night Bar',
      openingHours: {
        mon: [{ open: '23:30', close: '00:15' }],
        tue: [{ open: '23:30', close: '00:15' }],
        wed: [{ open: '23:30', close: '00:15' }],
        thu: [{ open: '23:30', close: '00:15' }],
        fri: [{ open: '23:30', close: '00:15' }],
        sat: [{ open: '23:30', close: '00:15' }],
        sun: [{ open: '23:30', close: '00:15' }],
      },
    };
    const customCatalog: PlanCatalog = {
      place: (id) => (id === 'p-late' ? lateNightPlace : TEST_CATALOG.place(id)),
      menuItem: (itemId) => TEST_CATALOG.menuItem(itemId),
      travelTime: () => ({ minutes: 10, distanceM: 2000 }),
    };

    const agent = new FakePlanAgent(new InMemoryPlaceRepository([lateNightPlace]));
    const out = await agent.buildSchedule({
      trip: {
        id: 't-late',
        groupId: 'g-1',
        title: 'Late Night',
        startDate: '2026-12-19',
        endDate: '2026-12-19',
      },
      userId: 'u-an',
      prompt: 'Late night bar',
      keptPlaceIds: ['p-late'],
      pinnedPlaceIds: [],
      removedPlaceIds: [],
      spending: TEST_SPENDING,
      catalog: customCatalog,
      forecast: null,
    });

    const stops = out.schedule.days.flatMap((d) => d.stops);
    expect(stops).toHaveLength(1);
    expect(stops[0]?.arrive).toBe('23:30');
    expect(stops[0]?.leave).toBe('00:15');

    const validation = validatePlan(out.schedule, {
      catalog: customCatalog,
      spending: TEST_SPENDING,
      forecast: null,
    });
    expect(validation.violations).toEqual([]);
  });
});

describe('ModelPlanAgent menu item ids (fake model, zero network)', () => {
  const scheduleWith = (...itemIds: string[]) => ({
    days: [TRIP.startDate, TRIP.endDate].map((date) => ({
      date,
      stops: [
        {
          placeId: 'p001',
          arrive: '09:00',
          leave: '10:00',
          items: itemIds.map((itemId) => ({ memberId: 'u-an', itemId })),
        },
      ],
    })),
  });
  const reply = (schedule: unknown) => ({ content: JSON.stringify({ schedule }) });
  const itemIdsOf = (schedule: Plan) =>
    schedule.days.flatMap((day) => day.stops.flatMap((stop) => stop.items.map((i) => i.itemId)));

  it('leaves invented item ids out of the draft that it returns at the 12-call limit', async () => {
    const calls = Array.from({ length: 13 }, (_, index) => ({
      id: `weather-${index + 1}`,
      name: 'get_weather',
      arguments: '{"date":"2026-12-12"}',
    }));
    const { schedule, warnings } = await runGuardrailSchedule([
      { toolCalls: calls },
      reply(scheduleWith('p001-m1', 'p001-1')),
    ]);

    expect(itemIdsOf(schedule)).toEqual(['p001-m1', 'p001-m1']);
    expect(computeCost(schedule, TEST_CATALOG, TEST_SPENDING).ok).toBe(true);
    expect(warnings.some((warning) => warning.includes('2 menu item'))).toBe(true);
  });

  it('leaves out an item of another place after the last repair round', async () => {
    const wrongPlace = reply(scheduleWith('p003-m1'));
    const { schedule } = await runGuardrailSchedule([wrongPlace, wrongPlace, wrongPlace]);

    expect(schedule.days.map((day) => day.stops[0]?.placeId)).toEqual(['p001', 'p001']);
    expect(itemIdsOf(schedule)).toEqual([]);
  });

  it('returns the repaired draft whole and without the warning', async () => {
    const repaired = scheduleWith('p001-m1');
    let repairRequest: string | null | undefined;
    const { schedule, warnings } = await runGuardrailSchedule([
      reply(scheduleWith('p001-1')),
      ({ messages }) => {
        repairRequest = messages.at(-1)?.content;
        return reply(repaired);
      },
    ]);

    expect(repairRequest).toContain('p001-m1');

    expect(schedule).toEqual(repaired);
    expect(warnings).toEqual([]);
  });

  it('drops incomplete places (missing opening hours or menu) from proposedPlaces (rule P4)', async () => {
    const { toolDeps } = await makeWorld();
    const checkedPlaces = openPlaces.slice(0, 8);
    expect(checkedPlaces).toHaveLength(8);
    const incompleteNoHours = { ...PLACE_A, id: 'p-no-hours', openingHours: null };
    const incompleteNoMenu = { ...PLACE_B, id: 'p-no-menu', menuItemCount: 0 };
    const customPlaces = [...checkedPlaces, incompleteNoHours, incompleteNoMenu];
    const customCatalog: PlanCatalog = {
      place: (placeId) => customPlaces.find((p) => p.id === placeId),
      menuItem: (itemId) => TEST_CATALOG.menuItem(itemId),
      travelTime: (from, to) => TEST_CATALOG.travelTime(from, to),
    };

    const model = new FakeModelClient([
      {
        content: JSON.stringify({
          places: [
            { placeId: incompleteNoHours.id, reason: 'Missing hours' },
            { placeId: incompleteNoMenu.id, reason: 'Missing menu' },
            ...checkedPlaces.map((place) => ({ placeId: place.id, reason: 'Checked place' })),
          ],
          dayFrame: 'Morning to evening',
        }),
      },
    ]);
    const agent = new ModelPlanAgent({
      modelClient: model,
      toolDeps: {
        ...toolDeps,
        places: new InMemoryPlaceRepository(customPlaces),
      },
    });

    const output = await agent.proposePlaces({
      planId: 'plan-p4-check',
      trip: TRIP,
      userId: 'u-an',
      prompt: 'Cafe and food',
      memberInterests: ['cafe'],
      catalog: customCatalog,
    });

    const proposedIds = output.places.map((p) => p.placeId);
    expect(proposedIds).not.toContain('p-no-hours');
    expect(proposedIds).not.toContain('p-no-menu');
    expect(proposedIds).toEqual(checkedPlaces.map((p) => p.id));
  });
});
