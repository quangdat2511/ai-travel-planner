import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccountRepository,
  InMemoryAccountRepository,
  type NewAccount,
  PostgresAccountRepository,
} from '../../src/auth/accounts.js';
import {
  authenticate,
  hashToken,
  InMemorySessionStore,
  PostgresSessionStore,
  SESSION_COOKIE_NAME,
  type SessionStore,
} from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/db.js';
import { migratedDb } from '../support/pglite.js';

// The in-memory and the Postgres repositories answer in the same way.

const CREATED_AT = new Date('2026-12-05T07:00:00Z');

function newAccount(id: string, email: string): NewAccount {
  return {
    id,
    email,
    displayName: `Name of ${id}`,
    passwordHash: `hash-of-${id}`,
    role: 'traveler',
    createdAt: CREATED_AT,
  };
}

let db: Db;

beforeAll(async () => {
  db = await migratedDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec('TRUNCATE users, sessions CASCADE');
});

const implementations: [string, () => { accounts: AccountRepository; sessions: SessionStore }][] = [
  [
    'in memory',
    () => {
      const accounts = new InMemoryAccountRepository();
      return { accounts, sessions: new InMemorySessionStore((id) => accounts.passwordVersion(id)) };
    },
  ],
  [
    'Postgres',
    () => ({ accounts: new PostgresAccountRepository(db), sessions: new PostgresSessionStore(db) }),
  ],
];

describe.each(implementations)('accounts, %s', (_name, make) => {
  it('makes an account without interests, and finds it by id', async () => {
    const { accounts } = make();
    const created = await accounts.create(newAccount('u-1', 'an@example.com'));
    const expected = {
      id: 'u-1',
      email: 'an@example.com',
      displayName: 'Name of u-1',
      role: 'traveler',
      interests: [],
      createdAt: CREATED_AT,
    };
    expect(created).toEqual(expected);
    expect(await accounts.findById('u-1')).toEqual(expected);
    expect(await accounts.findById('u-2')).toBeNull();
  });

  it('refuses a second account with the same email, whatever the letter case', async () => {
    const { accounts } = make();
    await accounts.create(newAccount('u-1', 'an@example.com'));
    expect(await accounts.create(newAccount('u-2', 'AN@example.com'))).toBe('email-taken');
    expect(await accounts.findById('u-2')).toBeNull();
  });

  it('finds the account and its password hash for a sign-in, whatever the letter case', async () => {
    const { accounts } = make();
    await accounts.create(newAccount('u-1', 'an@example.com'));
    const found = await accounts.findForSignIn('An@Example.com');
    expect(found?.account.id).toBe('u-1');
    expect(found?.passwordHash).toBe('hash-of-u-1');
    expect(found?.account).not.toHaveProperty('passwordHash');
    expect(await accounts.findForSignIn('nobody@example.com')).toBeNull();
  });

  it('replaces the interests of one account only', async () => {
    const { accounts } = make();
    await accounts.create(newAccount('u-1', 'an@example.com'));
    await accounts.create(newAccount('u-2', 'binh@example.com'));

    const updated = await accounts.setInterests('u-1', ['street_food', 'history']);
    expect(updated?.interests).toEqual(['street_food', 'history']);
    expect((await accounts.findById('u-1'))?.interests).toEqual(['street_food', 'history']);
    expect((await accounts.findById('u-2'))?.interests).toEqual([]);
    expect(await accounts.setInterests('u-none', ['cafe'])).toBeNull();
  });

  it('renames one account independently of other profile edits', async () => {
    const { accounts } = make();
    const created = await accounts.create(newAccount('u-1', 'an@example.com'));
    const other = await accounts.create(newAccount('u-2', 'binh@example.com'));
    if (created === 'email-taken') throw new Error('Expected a new account.');

    const [renamed] = await Promise.all([
      accounts.setDisplayName(created.id, 'Nguyễn An'),
      accounts.setInterests(created.id, ['cafe']),
    ]);
    expect(renamed?.displayName).toBe('Nguyễn An');
    expect(await accounts.findById(created.id)).toEqual({
      ...created,
      displayName: 'Nguyễn An',
      interests: ['cafe'],
    });
    expect(await accounts.findById('u-2')).toEqual(other);
    expect(await accounts.findPasswordHash(created.id)).toBe('hash-of-u-1');
    expect(await accounts.setDisplayName('u-none', 'Nobody')).toBeNull();
  });

  it('makes or updates an account by email for the seed, and keeps its id', async () => {
    const { accounts } = make();
    const first = await accounts.upsertByEmail({
      ...newAccount('u-1', 'seed@example.com'),
      interests: ['food'],
    });
    expect(first.interests).toEqual(['food']);

    const second = await accounts.upsertByEmail({
      ...newAccount('u-other', 'SEED@example.com'),
      displayName: 'New name',
      passwordHash: 'new-hash',
      role: 'admin',
      interests: ['view'],
    });
    expect(second).toEqual({
      id: 'u-1',
      email: 'seed@example.com',
      displayName: 'New name',
      role: 'admin',
      interests: ['view'],
      createdAt: CREATED_AT,
    });
    expect((await accounts.findForSignIn('seed@example.com'))?.passwordHash).toBe('new-hash');
    expect(await accounts.findById('u-other')).toBeNull();
  });
});

describe.each(implementations)('sessions, %s', (_name, make) => {
  it('makes, finds and deletes a session', async () => {
    const { accounts, sessions } = make();
    await accounts.create({ ...newAccount('u-1', 'an@example.com'), role: 'business' });
    const expiresAt = new Date('2026-12-12T07:00:00Z');

    await sessions.create('token-a', { userId: 'u-1', role: 'business', expiresAt });
    expect(await sessions.find('token-a')).toEqual({ userId: 'u-1', role: 'business', expiresAt });

    await sessions.delete('token-a');
    expect(await sessions.find('token-a')).toBeNull();
    await expect(sessions.delete('token-a')).resolves.toBeUndefined();
  });
});

describe('PostgresSessionStore.create', () => {
  it('stores the hash of the token, never the token', async () => {
    await new PostgresAccountRepository(db).create(newAccount('u-1', 'an@example.com'));
    await new PostgresSessionStore(db).create('token-a', {
      userId: 'u-1',
      role: 'traveler',
      expiresAt: new Date('2026-12-12T07:00:00Z'),
    });
    const rows = await db.query<{ token_hash: string }>('SELECT token_hash FROM sessions');
    expect(rows).toEqual([{ token_hash: hashToken('token-a') }]);
  });

  it('authenticates via session cookie when Authorization header is absent', async () => {
    const store = new InMemorySessionStore(() => 0);
    const expiresAt = new Date('2026-12-12T07:00:00Z');
    await store.create('cookie-tok-1', { userId: 'u-1', role: 'traveler', expiresAt });
    const now = new Date('2026-12-06T07:00:00Z').getTime();

    const ok = await authenticate(
      undefined,
      store,
      now,
      `other=1; ${SESSION_COOKIE_NAME}=cookie-tok-1`,
    );
    expect(ok).toEqual({
      token: 'cookie-tok-1',
      session: { userId: 'u-1', role: 'traveler', expiresAt },
    });

    // An explicit invalid Authorization header must not fall back to a valid cookie.
    const badHeader = await authenticate(
      'Bearer wrong',
      store,
      now,
      `${SESSION_COOKIE_NAME}=cookie-tok-1`,
    );
    expect(badHeader).toBe('invalid');
  });
});
