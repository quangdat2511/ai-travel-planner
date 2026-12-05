import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { scryptHasher } from '../../src/auth/passwords.js';
import { parseSeedFile, seedAccounts } from '../../src/auth/seed.js';

const passwords = scryptHasher({ N: 1024, r: 8, p: 1 });
const now = () => new Date('2026-12-05T07:00:00Z');

const ENTRIES = [
  {
    email: 'Linh@Example.test',
    displayName: 'Linh',
    password: 'linh test pass phrase',
    role: 'traveler',
    interests: ['street_food', 'cafe'],
  },
  {
    email: 'admin@example.test',
    displayName: 'Admin',
    password: 'admin test pass phrase',
    role: 'admin',
    interests: [],
  },
];

describe('parseSeedFile', () => {
  it('reads a list of accounts and makes the emails lowercase', () => {
    const entries = parseSeedFile(ENTRIES);
    expect(entries.map((entry) => entry.email)).toEqual([
      'linh@example.test',
      'admin@example.test',
    ]);
  });

  it.each([
    ['a list that is not an array', { accounts: ENTRIES }],
    ['an unknown role', [{ ...ENTRIES[0], role: 'owner' }]],
    ['a password of 7 characters', [{ ...ENTRIES[0], password: 'x'.repeat(7) }]],
    ['an interest outside the list', [{ ...ENTRIES[0], interests: ['sushi'] }]],
    ['an unknown field', [{ ...ENTRIES[0], id: 'u-1' }]],
    ['one email twice', [ENTRIES[0], { ...ENTRIES[1], email: 'LINH@example.test' }]],
  ])('refuses %s', (_name, json) => {
    expect(() => parseSeedFile(json)).toThrow();
  });

  it('never puts a password in its error message', () => {
    const json = [{ ...ENTRIES[0], role: 'owner' }];
    expect(() => parseSeedFile(json)).not.toThrow(/linh test pass phrase/);
  });
});

describe('seedAccounts', () => {
  it('makes the accounts, then updates them on a second run without a duplicate', async () => {
    const accounts = new InMemoryAccountRepository();
    let next = 0;
    const deps = { accounts, passwords, now, newId: () => `u-${String(++next)}` };

    const first = await seedAccounts(parseSeedFile(ENTRIES), deps);
    expect(first).toEqual([
      { email: 'linh@example.test', id: 'u-1', role: 'traveler' },
      { email: 'admin@example.test', id: 'u-2', role: 'admin' },
    ]);

    const changed = [{ ...ENTRIES[0], displayName: 'Linh N.', password: 'a new pass phrase' }];
    const second = await seedAccounts(parseSeedFile(changed), deps);
    expect(second).toEqual([{ email: 'linh@example.test', id: 'u-1', role: 'traveler' }]);

    const linh = await accounts.findForSignIn('linh@example.test');
    expect(linh?.account.displayName).toBe('Linh N.');
    expect(linh?.account.interests).toEqual(['street_food', 'cafe']);
    expect(await passwords.verify('a new pass phrase', linh?.passwordHash ?? '')).toBe(true);
    expect(await passwords.verify('linh test pass phrase', linh?.passwordHash ?? '')).toBe(false);
  });
});
