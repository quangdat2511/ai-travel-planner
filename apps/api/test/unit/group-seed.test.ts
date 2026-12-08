import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { scryptHasher } from '../../src/auth/passwords.js';
import { parseSeedFile, seedAccounts } from '../../src/auth/seed.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { parseGroupSeedFile, seedGroups } from '../../src/groups/seed.js';

// The seed of the test group of the deploy (#18): four test accounts in one group, each with
// another spending cap.

const passwords = scryptHasher({ N: 1024, r: 8, p: 1 });
const now = () => new Date('2026-12-08T07:00:00Z');

const ACCOUNTS = ['an', 'binh', 'chi', 'dung'].map((name) => ({
  email: `${name}@example.test`,
  displayName: name,
  password: `${name} test pass phrase`,
  role: 'traveler',
  interests: [],
}));

const GROUP = {
  name: '  Weekend in Saigon ',
  budgetVnd: 8_000_000,
  owner: 'an@example.test',
  members: [
    { email: 'an@example.test', spendingCapVnd: 4_000_000 },
    { email: 'Binh@Example.test', spendingCapVnd: 2_500_000 },
    { email: 'chi@example.test', spendingCapVnd: 1_500_000 },
    { email: 'dung@example.test', spendingCapVnd: null },
  ],
};

async function setUp() {
  const accounts = new InMemoryAccountRepository();
  const groups = new InMemoryGroupRepository();
  let next = 0;
  const seeded = await seedAccounts(parseSeedFile(ACCOUNTS), {
    accounts,
    passwords,
    now,
    newId: () => `u-${String(++next)}`,
  });
  const idOf = Object.fromEntries(seeded.map((account) => [account.email, account.id]));
  let nextGroup = 0;
  const deps = { accounts, groups, now, newId: () => `g-${String(++nextGroup)}` };
  return { groups, deps, idOf };
}

describe('parseGroupSeedFile', () => {
  it('reads a list of groups, trims the name and makes the emails lowercase', () => {
    const [group] = parseGroupSeedFile([GROUP]);
    expect(group?.name).toBe('Weekend in Saigon');
    expect(group?.owner).toBe('an@example.test');
    expect(group?.members.map((member) => member.email)).toEqual([
      'an@example.test',
      'binh@example.test',
      'chi@example.test',
      'dung@example.test',
    ]);
  });

  const member = (index: number, change: object) =>
    GROUP.members.map((item, at) => (at === index ? { ...item, ...change } : item));

  it.each([
    ['a list that is not an array', { groups: [GROUP] }],
    ['an owner who is not a member', [{ ...GROUP, owner: 'linh@example.test' }]],
    ['one member twice', [{ ...GROUP, members: member(3, { email: 'BINH@example.test' }) }]],
    ['a cap below 0', [{ ...GROUP, members: member(1, { spendingCapVnd: -1 }) }]],
    [
      'a cap that is not a whole number',
      [{ ...GROUP, members: member(1, { spendingCapVnd: 1.5 }) }],
    ],
    ['a total above 1000000000', [{ ...GROUP, budgetVnd: 1_000_000_001 }]],
    ['a name of spaces only', [{ ...GROUP, name: '   ' }]],
    ['a group without members', [{ ...GROUP, members: [] }]],
    ['an unknown field', [{ ...GROUP, id: 'g-1' }]],
    ['a member without a cap field', [{ ...GROUP, members: [{ email: 'an@example.test' }] }]],
  ])('refuses %s', (_name, json) => {
    expect(() => parseGroupSeedFile(json)).toThrow();
  });
});

describe('seedGroups', () => {
  it('makes the group: the owner first, then the members in the order of the file', async () => {
    const { groups, deps, idOf } = await setUp();

    const result = await seedGroups(parseGroupSeedFile([GROUP]), deps);
    expect(result).toEqual([{ id: 'g-1', name: 'Weekend in Saigon', members: 4 }]);

    const group = await groups.find('g-1');
    expect(group?.ownerId).toBe(idOf['an@example.test']);
    expect(group?.budgetVnd).toBe(8_000_000);
    expect(group?.members.map((m) => [m.userId, m.spendingCapVnd])).toEqual([
      [idOf['an@example.test'], 4_000_000],
      [idOf['binh@example.test'], 2_500_000],
      [idOf['chi@example.test'], 1_500_000],
      [idOf['dung@example.test'], null],
    ]);
  });

  it('updates the same group on a second run, without a second group', async () => {
    const { groups, deps, idOf } = await setUp();
    await seedGroups(parseGroupSeedFile([GROUP]), deps);

    const changed = {
      ...GROUP,
      budgetVnd: 9_000_000,
      members: GROUP.members.map((m) => ({ ...m, spendingCapVnd: 1_000_000 })),
    };
    const result = await seedGroups(parseGroupSeedFile([changed]), deps);
    expect(result).toEqual([{ id: 'g-1', name: 'Weekend in Saigon', members: 4 }]);

    const owned = await groups.listForMember(idOf['an@example.test'] ?? '');
    expect(owned.map((group) => group.id)).toEqual(['g-1']);
    expect(owned[0]?.budgetVnd).toBe(9_000_000);
    expect(owned[0]?.members.map((m) => m.spendingCapVnd)).toEqual([
      1_000_000, 1_000_000, 1_000_000, 1_000_000,
    ]);
  });

  it('changes nothing when an email has no account, and names the member', async () => {
    const { groups, deps, idOf } = await setUp();
    const stranger = {
      ...GROUP,
      members: [...GROUP.members, { email: 'linh@example.test', spendingCapVnd: 1 }],
    };

    await expect(seedGroups(parseGroupSeedFile([stranger]), deps)).rejects.toThrow(/0\.members\.4/);
    expect(await groups.listForMember(idOf['an@example.test'] ?? '')).toEqual([]);
  });
});
