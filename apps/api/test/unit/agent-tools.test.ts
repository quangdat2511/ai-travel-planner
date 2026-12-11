import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import {
  executePlanTool,
  PLAN_TOOL_DEFINITIONS,
  type ToolContext,
  type ToolDeps,
  type ToolLogEntry,
} from '../../src/plans/tools.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { catalogOfPlaces, solo } from '../support/plan-fixtures.js';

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
    expect(names).toContain('get_profile');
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
