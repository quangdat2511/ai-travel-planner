import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { loadDataset } from '../../src/data/dataset.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { catalogOf } from '../../src/plans/catalog.js';
import { fetchOpenMeteoForecast } from '../../src/plans/forecast.js';
import { weatherFixture } from '../support/weather-fixtures.js';
import {
  executePlanTool,
  PLAN_TOOL_DEFINITIONS,
  TOOL_NAMES,
  type ToolContext,
  type ToolDeps,
  type ToolLogEntry,
} from '../../src/plans/tools.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { catalogOfPlaces, DATA_DIR, solo } from '../support/plan-fixtures.js';

async function createToolWorld(): Promise<{
  deps: ToolDeps;
  soloContext: ToolContext;
  groupContext: ToolContext;
  toolLog: ToolLogEntry[];
}> {
  const accounts = new InMemoryAccountRepository();
  await accounts.create({
    id: 'u-alice',
    email: 'alice@example.com',
    displayName: 'Alice Nguyen',
    passwordHash: 'hash',
    role: 'traveler',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  await accounts.setInterests('u-alice', ['cafe', 'history']);

  await accounts.create({
    id: 'u-bob',
    email: 'bob@example.com',
    displayName: 'Bob Tran',
    passwordHash: 'hash',
    role: 'traveler',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  await accounts.setInterests('u-bob', ['street_food', 'history']);

  await accounts.create({
    id: 'u-outsider',
    email: 'outsider@example.com',
    displayName: 'Secret Outsider',
    passwordHash: 'hash',
    role: 'traveler',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  await accounts.setInterests('u-outsider', ['nightlife']);

  const userPlaces = new InMemoryUserPlaceRepository();
  userPlaces.checkIn('u-alice', 'p001');
  userPlaces.checkIn('u-bob', 'p002');
  userPlaces.checkIn('u-outsider', 'p099');

  const groups = new InMemoryGroupRepository({
    'g-trip': ['u-alice', 'u-bob'],
    'g-other': ['u-outsider'],
  });

  let tick = 0;
  const deps: ToolDeps = {
    accounts,
    userPlaces,
    groups,
    places: new InMemoryPlaceRepository([]),
    catalog: catalogOfPlaces([]),
    menuOf: () => [],
    now: () => new Date(1_700_000_000_000 + tick++ * 25),
  };

  const toolLog: ToolLogEntry[] = [];
  const soloContext: ToolContext = {
    userId: 'u-alice',
    groupId: null,
    spending: solo('u-alice', 500_000),
    toolLog,
  };
  const groupContext: ToolContext = {
    userId: 'u-alice',
    groupId: 'g-trip',
    spending: {
      kind: 'group',
      totalVnd: 1_000_000,
      capsVnd: { 'u-alice': 500_000, 'u-bob': 500_000 },
    },
    toolLog,
  };

  return { deps, soloContext, groupContext, toolLog };
}

describe('plan tools framework and get_profile', () => {
  it('registers get_profile in PLAN_TOOL_DEFINITIONS', () => {
    const names = PLAN_TOOL_DEFINITIONS.map((d) => d.name);
    expect(names).toEqual([...TOOL_NAMES]);
    expect(names).toHaveLength(7);
  });

  it('returns group member interests and visited places without names or emails', async () => {
    const { deps, groupContext, toolLog } = await createToolWorld();
    const result = await executePlanTool('get_profile', {}, groupContext, deps);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      mode: 'group',
      members: [
        { memberId: 'u-alice', interests: ['cafe', 'history'], visitedPlaceIds: ['p001'] },
        { memberId: 'u-bob', interests: ['street_food', 'history'], visitedPlaceIds: ['p002'] },
      ],
      combinedInterests: ['cafe', 'history', 'street_food'],
      visitedPlaceIds: ['p001', 'p002'],
    });

    const serialized = JSON.stringify(result.data);
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('Alice Nguyen');
    expect(serialized).not.toContain('bob@example.com');
    expect(serialized).not.toContain('Bob Tran');
    expect(serialized).not.toContain('u-outsider');
    expect(serialized).not.toContain('p099');

    expect(toolLog).toHaveLength(1);
    expect(toolLog[0]).toMatchObject({
      tool: 'get_profile',
      arguments: {},
      ok: true,
      summary: 'group profile (2 members)',
    });
    expect(toolLog[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('returns solo profile for session user when groupId is null', async () => {
    const { deps, soloContext } = await createToolWorld();
    const result = await executePlanTool('get_profile', '{}', soloContext, deps);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      mode: 'solo',
      members: [{ memberId: 'u-alice', interests: ['cafe', 'history'], visitedPlaceIds: ['p001'] }],
      combinedInterests: ['cafe', 'history'],
      visitedPlaceIds: ['p001'],
    });
  });

  it('rejects prompt injection attempting to pass another userId, memberId, or groupId', async () => {
    const { deps, soloContext, toolLog } = await createToolWorld();

    for (const injected of [
      { userId: 'u-outsider' },
      { memberId: 'u-outsider' },
      { groupId: 'g-other' },
    ]) {
      const result = await executePlanTool('get_profile', injected, soloContext, deps);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('forbidden_argument');
    }

    const outsiderText = JSON.stringify(toolLog);
    expect(outsiderText).not.toContain('nightlife');
    expect(outsiderText).not.toContain('p099');
  });

  it('refuses access if session user is not a member of session group', async () => {
    const { deps, toolLog } = await createToolWorld();
    const badContext: ToolContext = {
      userId: 'u-alice',
      groupId: 'g-other',
      spending: solo('u-alice', 500_000),
      toolLog,
    };

    const result = await executePlanTool('get_profile', {}, badContext, deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('forbidden');
  });

  it('returns structured errors for unknown tools and malformed JSON without throwing', async () => {
    const { deps, soloContext, toolLog } = await createToolWorld();

    const unknown = await executePlanTool('drop_database', {}, soloContext, deps);
    expect(unknown).toEqual({
      ok: false,
      error: { code: 'unknown_tool', message: 'Unknown tool "drop_database".' },
    });

    const badJson = await executePlanTool('get_profile', '{not-json', soloContext, deps);
    expect(badJson).toEqual({
      ok: false,
      error: { code: 'invalid_arguments', message: 'Arguments must be valid JSON.' },
    });

    const extraArg = await executePlanTool('get_profile', { foo: 'bar' }, soloContext, deps);
    expect(extraArg.ok).toBe(false);
    if (!extraArg.ok) {
      expect(extraArg.error.code).toBe('invalid_arguments');
      expect(extraArg.error.issues?.length).toBeGreaterThan(0);
    }

    expect(toolLog).toHaveLength(3);
  });
});

describe('search_places tool', () => {
  it('filters by type, district, priceLevels, and openAt and caps returned count', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, groupContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      places: new InMemoryPlaceRepository(dataset.places),
      menuOf: dataset.menuOf,
    };

    const result = await executePlanTool(
      'search_places',
      {
        types: ['museum'],
        districts: ['quan-1', 'quan-3'],
        priceLevels: [1, 2],
        openAt: { date: '2026-12-07', time: '09:30' },
        limit: 5,
      },
      groupContext,
      realDeps,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      totalMatched: number;
      returnedCount: number;
      places: { id: string; type: string; district: string; priceLevel: number }[];
    };
    expect(data.returnedCount).toBeGreaterThan(0);
    expect(data.returnedCount).toBeLessThanOrEqual(5);
    for (const p of data.places) {
      expect(p.type).toBe('museum');
      expect(['quan-1', 'quan-3']).toContain(p.district);
      expect([1, 2]).toContain(p.priceLevel);
    }
  });

  it('never returns all 150 places at once and never returns incomplete places (rule P4)', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const sample = dataset.places[0];
    expect(sample).toBeDefined();
    if (sample === undefined) return;

    const incompleteNoHours = { ...sample, id: 'p-no-hours', openingHours: null };
    const incompleteNoMenu = { ...sample, id: 'p-no-menu', menuItemCount: 0 };

    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      places: new InMemoryPlaceRepository([incompleteNoHours, incompleteNoMenu, ...dataset.places]),
      menuOf: dataset.menuOf,
    };

    const result = await executePlanTool('search_places', {}, soloContext, realDeps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      totalMatched: number;
      returnedCount: number;
      places: { id: string }[];
    };
    expect(data.returnedCount).toBe(10);
    expect(data.totalMatched).toBe(150);

    const overLimit = await executePlanTool('search_places', { limit: 150 }, soloContext, realDeps);
    expect(overLimit.ok).toBe(false);
    if (!overLimit.ok) expect(overLimit.error.code).toBe('invalid_arguments');

    const ids = data.places.map((p) => p.id);
    expect(ids).not.toContain('p-no-hours');
    expect(ids).not.toContain('p-no-menu');
  });

  it('excludes places visited by session group members when excludeVisited is true', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, groupContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      places: new InMemoryPlaceRepository(dataset.places.slice(0, 5)),
      menuOf: dataset.menuOf,
    };

    const result = await executePlanTool(
      'search_places',
      { excludeVisited: true, limit: 10 },
      groupContext,
      realDeps,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { places: { id: string }[] };
    const ids = data.places.map((p) => p.id);
    expect(ids).not.toContain('p001');
    expect(ids).not.toContain('p002');
  });
});

describe('get_menu tool', () => {
  it('returns menu items and tickets with integer VND prices for a valid place', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      places: new InMemoryPlaceRepository(dataset.places),
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const result = await executePlanTool('get_menu', { placeId: 'p001' }, soloContext, realDeps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      placeId: string;
      ticketPriceVnd: number;
      items: { itemId: string; name: string; kind: string; priceVnd: number }[];
    };
    expect(data.placeId).toBe('p001');
    expect(data.items.length).toBeGreaterThanOrEqual(1);
    expect(data.items.length).toBeLessThanOrEqual(8);
    for (const item of data.items) {
      expect(Number.isInteger(item.priceVnd)).toBe(true);
      expect(item.priceVnd).toBeGreaterThanOrEqual(0);
    }
  });

  it('returns not_found for unknown placeId and rejects forbidden userId', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const missing = await executePlanTool('get_menu', { placeId: 'p999' }, soloContext, realDeps);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('not_found');

    const injected = await executePlanTool(
      'get_menu',
      { placeId: 'p001', userId: 'u-outsider' },
      soloContext,
      realDeps,
    );
    expect(injected.ok).toBe(false);
    if (!injected.ok) expect(injected.error.code).toBe('forbidden_argument');
  });

  it('supports batch placeIds while preserving single placeId response', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const batch = await executePlanTool(
      'get_menu',
      { placeIds: ['p001', 'p002'] },
      soloContext,
      realDeps,
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    const data = batch.data as { menus: { placeId: string; items: unknown[] }[] };
    expect(data.menus.map((m) => m.placeId)).toEqual(['p001', 'p002']);
    expect(data.menus[0]?.items.length).toBeGreaterThanOrEqual(1);
    expect(data.menus[1]?.items.length).toBeGreaterThanOrEqual(1);
  });
});

describe('get_travel_time tool', () => {
  it('looks up motorbike travel times and distances from the dataset matrix', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const result = await executePlanTool(
      'get_travel_time',
      { placeIds: ['p001', 'p002', 'p003'], allPairs: true },
      soloContext,
      realDeps,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      legs: {
        fromPlaceId: string;
        toPlaceId: string;
        known: boolean;
        minutes: number | null;
        distanceM: number | null;
      }[];
      pairs: {
        fromPlaceId: string;
        toPlaceId: string;
        known: boolean;
        minutes: number | null;
        distanceM: number | null;
      }[];
    };
    expect(data.legs).toHaveLength(2);
    expect(data.legs[0]?.known).toBe(true);
    expect(typeof data.legs[0]?.minutes).toBe('number');
    expect(typeof data.legs[0]?.distanceM).toBe('number');
    expect(data.pairs).toHaveLength(6);
  });

  it('reports known: false for unknown place IDs and validates array length', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const unknownLeg = await executePlanTool(
      'get_travel_time',
      { placeIds: ['p001', 'p999'] },
      soloContext,
      realDeps,
    );
    expect(unknownLeg.ok).toBe(true);
    if (!unknownLeg.ok) return;
    const data = unknownLeg.data as { legs: { known: boolean; minutes: number | null }[] };
    expect(data.legs[0]).toMatchObject({ known: false, minutes: null });

    const tooShort = await executePlanTool(
      'get_travel_time',
      { placeIds: ['p001'] },
      soloContext,
      realDeps,
    );
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) expect(tooShort.error.code).toBe('invalid_arguments');
  });
});

describe('compute_cost tool', () => {
  it('computes exact integer VND cost from dataset menu for session members', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, groupContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const p001Menu = dataset.menuOf('p001');
    const firstItem = p001Menu[0];
    expect(firstItem).toBeDefined();
    if (firstItem === undefined) return;

    const result = await executePlanTool(
      'compute_cost',
      {
        plan: {
          days: [
            {
              date: '2026-12-07',
              stops: [
                {
                  placeId: 'p001',
                  arrive: '09:00',
                  leave: '10:30',
                  items: [
                    { memberId: 'u-alice', itemId: firstItem.itemId },
                    { memberId: 'u-bob', itemId: firstItem.itemId },
                  ],
                },
              ],
            },
          ],
        },
      },
      groupContext,
      realDeps,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      totalVnd: number;
      perMember: { memberId: string; totalVnd: number }[];
    };
    expect(data.totalVnd).toBe(firstItem.priceVnd * 2);
    expect(data.perMember).toEqual([
      { memberId: 'u-alice', totalVnd: firstItem.priceVnd },
      { memberId: 'u-bob', totalVnd: firstItem.priceVnd },
    ]);
  });

  it('rejects outsider memberId inside plan items using session spending limits', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, groupContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const firstItem = dataset.menuOf('p001')[0];
    expect(firstItem).toBeDefined();
    if (firstItem === undefined) return;

    const result = await executePlanTool(
      'compute_cost',
      {
        plan: {
          days: [
            {
              date: '2026-12-07',
              stops: [
                {
                  placeId: 'p001',
                  arrive: '09:00',
                  leave: '10:30',
                  items: [{ memberId: 'u-outsider', itemId: firstItem.itemId }],
                },
              ],
            },
          ],
        },
      },
      groupContext,
      realDeps,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('invalid_references');
      expect(result.error.issues?.[0]?.message).toContain('u-outsider');
    }
  });
});

describe('validate_plan tool', () => {
  it('validates a compliant plan with zero violations', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, soloContext } = await createToolWorld();
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
      forecast: weatherFixture('weather-rain.json'),
    };

    const p001Menu = dataset.menuOf('p001');
    const firstItem = p001Menu[0];
    expect(firstItem).toBeDefined();
    if (firstItem === undefined) return;

    const result = await executePlanTool(
      'validate_plan',
      {
        plan: {
          days: [
            {
              date: '2026-12-07',
              stops: [
                {
                  placeId: 'p001',
                  arrive: '07:30',
                  leave: '09:00',
                  items: [{ memberId: 'u-alice', itemId: firstItem.itemId }],
                },
              ],
            },
          ],
        },
      },
      soloContext,
      realDeps,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({ valid: true, violations: [] });
  });

  it('reports V4 budget violation using session spending limits and rejects forbidden arguments', async () => {
    const dataset = await loadDataset(DATA_DIR);
    const { deps, toolLog } = await createToolWorld();
    const tightContext: ToolContext = {
      userId: 'u-alice',
      groupId: null,
      spending: solo('u-alice', 1_000),
      toolLog,
    };
    const realDeps: ToolDeps = {
      ...deps,
      catalog: catalogOf(dataset),
      menuOf: dataset.menuOf,
    };

    const paidItem = dataset.menuOf('p001').find((item) => item.priceVnd > 1_000);
    expect(paidItem).toBeDefined();
    if (paidItem === undefined) return;

    const result = await executePlanTool(
      'validate_plan',
      {
        plan: {
          days: [
            {
              date: '2026-12-07',
              stops: [
                {
                  placeId: 'p001',
                  arrive: '09:00',
                  leave: '10:00',
                  items: [{ memberId: 'u-alice', itemId: paidItem.itemId }],
                },
              ],
            },
          ],
        },
      },
      tightContext,
      realDeps,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { valid: boolean; violations: { rule: string }[] };
    expect(data.valid).toBe(false);
    expect(data.violations.some((v) => v.rule === 'V4')).toBe(true);

    const injected = await executePlanTool(
      'validate_plan',
      {
        userId: 'u-outsider',
        plan: {
          days: [
            {
              date: '2026-12-07',
              stops: [{ placeId: 'p001', arrive: '09:00', leave: '10:00', items: [] }],
            },
          ],
        },
      },
      tightContext,
      realDeps,
    );
    expect(injected.ok).toBe(false);
    if (!injected.ok) expect(injected.error.code).toBe('forbidden_argument');
  });
});

describe('get_weather tool', () => {
  it('reads hourly rain from static forecast fixture and flags rainRisk > 60%', async () => {
    const { deps, soloContext } = await createToolWorld();
    const weatherDeps: ToolDeps = {
      ...deps,
      forecast: weatherFixture('weather-rain.json'),
    };

    const result = await executePlanTool(
      'get_weather',
      { startDate: '2026-12-07', endDate: '2026-12-08' },
      soloContext,
      weatherDeps,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      rainLimitPercent: number;
      hours: { date: string; hour: number; probabilityPercent: number | null; rainRisk: boolean }[];
      holidays: { date: string; name: string }[];
    };
    expect(data.rainLimitPercent).toBe(60);
    const hour8 = data.hours.find((h) => h.date === '2026-12-07' && h.hour === 8);
    const hour9 = data.hours.find((h) => h.date === '2026-12-07' && h.hour === 9);
    expect(hour8).toMatchObject({ probabilityPercent: 60, rainRisk: false });
    expect(hour9).toMatchObject({ probabilityPercent: 61, rainRisk: true });
    expect(data.holidays).toEqual([]);
  });

  it('loads Open-Meteo forecast via loadForecast and returns Vietnam public holidays', async () => {
    const { deps, soloContext } = await createToolWorld();
    const fakeFetch = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            hourly: {
              time: ['2026-04-30T09:00', '2026-04-30T10:00'],
              precipitation_probability: [15, 80],
            },
          }),
      });

    const weatherDeps: ToolDeps = {
      ...deps,
      loadForecast: (start, end) => fetchOpenMeteoForecast(start, end, fakeFetch),
    };

    const result = await executePlanTool(
      'get_weather',
      { startDate: '2026-04-30', endDate: '2026-05-01' },
      soloContext,
      weatherDeps,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      hours: { date: string; hour: number; rainRisk: boolean }[];
      holidays: { date: string; nameEn: string }[];
    };
    expect(data.hours).toHaveLength(2);
    expect(data.hours[1]).toMatchObject({ date: '2026-04-30', hour: 10, rainRisk: true });
    expect(data.holidays.map((h) => h.date)).toEqual(['2026-04-30', '2026-05-01']);
  });

  it('rejects endDate earlier than startDate', async () => {
    const { deps, soloContext } = await createToolWorld();
    const result = await executePlanTool(
      'get_weather',
      { startDate: '2026-12-10', endDate: '2026-12-07' },
      soloContext,
      deps,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('invalid_arguments');
  });
});
