import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgresAccountRepository } from '../../src/auth/accounts.js';
import { hashToken } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/db.js';
import {
  type GroupRepository,
  InMemoryGroupRepository,
  PostgresGroupRepository,
} from '../../src/groups/repository.js';
import { migratedDb } from '../support/pglite.js';

// The in-memory and the Postgres group repositories answer in the same way.

const T0 = new Date('2026-12-05T07:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

let db: Db;

beforeAll(async () => {
  db = await migratedDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec('TRUNCATE users, groups CASCADE');
  const accounts = new PostgresAccountRepository(db);
  for (const id of ['u-1', 'u-2', 'u-3']) {
    await accounts.create({
      id,
      email: `${id}@example.test`,
      displayName: id,
      passwordHash: 'hash',
      role: 'traveler',
      createdAt: T0,
    });
  }
});

const implementations: [string, () => GroupRepository][] = [
  ['in memory', () => new InMemoryGroupRepository()],
  ['Postgres', () => new PostgresGroupRepository(db)],
];

describe.each(implementations)('groups, %s', (_name, make) => {
  async function weekend(groups: GroupRepository): Promise<void> {
    await groups.create({
      id: 'g-1',
      name: 'Weekend',
      budgetVnd: 6_000_000,
      ownerId: 'u-1',
      createdAt: T0,
    });
  }

  it('makes a group whose only member is the owner, without a cap', async () => {
    const groups = make();
    await weekend(groups);
    const expected = {
      id: 'g-1',
      name: 'Weekend',
      budgetVnd: 6_000_000,
      ownerId: 'u-1',
      createdAt: T0,
      members: [{ userId: 'u-1', spendingCapVnd: null, joinedAt: T0 }],
    };
    expect(await groups.find('g-1')).toEqual(expected);
    expect(await groups.find('g-none')).toBeNull();
    expect(await groups.memberIds('g-1')).toEqual(['u-1']);
  });

  it('adds a member once, in the order of joining', async () => {
    const groups = make();
    await weekend(groups);
    await groups.addMember('g-1', 'u-3', at(1));
    await groups.addMember('g-1', 'u-2', at(2));
    const again = await groups.addMember('g-1', 'u-3', at(3));

    expect(again?.members).toEqual([
      { userId: 'u-1', spendingCapVnd: null, joinedAt: T0 },
      { userId: 'u-3', spendingCapVnd: null, joinedAt: at(1) },
      { userId: 'u-2', spendingCapVnd: null, joinedAt: at(2) },
    ]);
    expect(await groups.addMember('g-none', 'u-2', at(4))).toBeNull();
  });

  it('keeps the order of joining for two members who join in the same millisecond', async () => {
    const groups = make();
    await weekend(groups);
    await groups.addMember('g-1', 'u-3', T0);
    const joined = await groups.addMember('g-1', 'u-2', T0);

    expect(joined?.members.map((member) => member.userId)).toEqual(['u-1', 'u-3', 'u-2']);
  });

  it('lists the groups of a member, the oldest first', async () => {
    const groups = make();
    await groups.create({
      id: 'g-b',
      name: 'B',
      budgetVnd: null,
      ownerId: 'u-1',
      createdAt: at(5),
    });
    await groups.create({
      id: 'g-a',
      name: 'A',
      budgetVnd: null,
      ownerId: 'u-2',
      createdAt: at(9),
    });
    await groups.create({
      id: 'g-c',
      name: 'C',
      budgetVnd: null,
      ownerId: 'u-2',
      createdAt: at(1),
    });
    await groups.addMember('g-a', 'u-1', at(10));

    expect((await groups.listForMember('u-1')).map((group) => group.id)).toEqual(['g-b', 'g-a']);
    expect((await groups.listForMember('u-3')).map((group) => group.id)).toEqual([]);
  });

  it('changes the name or the total, and keeps the other field', async () => {
    const groups = make();
    await weekend(groups);

    expect((await groups.update('g-1', { name: 'Long weekend' }))?.budgetVnd).toBe(6_000_000);
    const cleared = await groups.update('g-1', { budgetVnd: null });
    expect(cleared?.name).toBe('Long weekend');
    expect(cleared?.budgetVnd).toBeNull();
    expect(await groups.update('g-none', { name: 'x' })).toBeNull();
  });

  it('sets the cap of a member only', async () => {
    const groups = make();
    await weekend(groups);
    await groups.addMember('g-1', 'u-2', at(1));

    expect(await groups.setSpendingCap('g-1', 'u-2', 1_500_000)).toEqual({
      userId: 'u-2',
      spendingCapVnd: 1_500_000,
      joinedAt: at(1),
    });
    expect((await groups.find('g-1'))?.members[0]?.spendingCapVnd).toBeNull();
    expect((await groups.setSpendingCap('g-1', 'u-2', null))?.spendingCapVnd).toBeNull();
    expect(await groups.setSpendingCap('g-1', 'u-3', 1)).toBeNull();
    expect(await groups.setSpendingCap('g-none', 'u-2', 1)).toBeNull();
  });

  it('finds an invite by its token', async () => {
    const groups = make();
    await weekend(groups);
    const expiresAt = at(7 * 24 * 60);
    await groups.createInvite('invite-token-a', { groupId: 'g-1', createdBy: 'u-1', expiresAt });

    expect(await groups.findInvite('invite-token-a')).toEqual({ groupId: 'g-1', expiresAt });
    expect(await groups.findInvite('invite-token-b')).toBeNull();
  });
});

describe('PostgresGroupRepository', () => {
  it('stores the hash of an invite token, never the token', async () => {
    const groups = new PostgresGroupRepository(db);
    await groups.create({ id: 'g-1', name: 'W', budgetVnd: null, ownerId: 'u-1', createdAt: T0 });
    await groups.createInvite('invite-token-a', {
      groupId: 'g-1',
      createdBy: 'u-1',
      expiresAt: at(60),
    });
    const rows = await db.query<{ token_hash: string }>('SELECT token_hash FROM group_invites');
    expect(rows).toEqual([{ token_hash: hashToken('invite-token-a') }]);
  });

  it('refuses a total below 0 in the database too', async () => {
    const groups = new PostgresGroupRepository(db);
    await expect(
      groups.create({ id: 'g-1', name: 'W', budgetVnd: -1, ownerId: 'u-1', createdAt: T0 }),
    ).rejects.toThrow();
  });
});
