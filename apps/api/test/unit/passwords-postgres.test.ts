import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgresAccountRepository } from '../../src/auth/accounts.js';
import { hashToken, PostgresSessionStore, type Session } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/db.js';
import { migrateDown, migrateUp, readMigrations } from '../../src/db/migrate.js';
import { migratedDb, pgliteDb } from '../support/pglite.js';

const now = new Date('2026-12-14T07:00:00Z');
const email = 'an@example.com';
const tokenHash = hashToken('test reset token');
const nextHash = hashToken('second reset token');
const session: Session = {
  userId: 'u-an',
  role: 'traveler',
  expiresAt: new Date('2026-12-21T07:00:00Z'),
};

function inMinutes(minutes: number) {
  return new Date(now.getTime() + minutes * 60_000);
}

describe('Postgres password management', () => {
  let db: Db;
  let accounts: PostgresAccountRepository;
  let sessions: PostgresSessionStore;

  beforeAll(async () => {
    db = await migratedDb();
    accounts = new PostgresAccountRepository(db);
    sessions = new PostgresSessionStore(db);
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec('TRUNCATE users CASCADE');
    await accounts.create({
      id: session.userId,
      email,
      displayName: 'An',
      passwordHash: 'original-hash',
      role: session.role,
      createdAt: now,
    });
  });

  it('stores a token digest, serializes issuing and accepting tokens, and revokes old sessions', async () => {
    await expect(sessions.create('first-session', session, 0)).resolves.toBe(true);
    await expect(accounts.issuePasswordReset(email.toUpperCase(), tokenHash, now)).resolves.toBe(
      email,
    );
    await expect(accounts.issuePasswordReset(email, nextHash, inMinutes(4))).resolves.toBeNull();
    await expect(db.query('SELECT password_reset_hash FROM users')).resolves.toEqual([
      { password_reset_hash: tokenHash },
    ]);
    await expect(accounts.issuePasswordReset(email, nextHash, inMinutes(5))).resolves.toBe(email);
    await expect(
      accounts.resetPassword(tokenHash, 'replaced-token-hash', inMinutes(5)),
    ).resolves.toBe(false);
    const attempts = await Promise.all([
      accounts.resetPassword(nextHash, 'candidate-one', inMinutes(5)),
      accounts.resetPassword(nextHash, 'candidate-two', inMinutes(5)),
    ]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await accounts.findForSignIn(email)).toMatchObject({
      passwordHash: attempts[0] ? 'candidate-one' : 'candidate-two',
      passwordVersion: 1,
    });
    await expect(accounts.hasPasswordReset(nextHash, inMinutes(6))).resolves.toBe(false);
    await expect(sessions.find('first-session')).resolves.toBeNull();
    await expect(sessions.create('stale-sign-in', session, 0)).resolves.toBe(false);
    await expect(sessions.create('fresh-sign-in', session, 1)).resolves.toBe(true);
    await expect(sessions.find('fresh-sign-in')).resolves.toEqual(session);
  });

  it('rejects an expired token and changes the password only when the prior hash still matches', async () => {
    await accounts.issuePasswordReset(email, tokenHash, now);
    await expect(accounts.hasPasswordReset(tokenHash, inMinutes(30))).resolves.toBe(false);
    await expect(
      accounts.resetPassword(tokenHash, 'expired-token-hash', inMinutes(30)),
    ).resolves.toBe(false);
    await accounts.issuePasswordReset(email, nextHash, inMinutes(30));
    await expect(
      accounts.changePassword(session.userId, 'wrong-hash', 'failed-hash'),
    ).resolves.toBe(false);
    await expect(accounts.hasPasswordReset(nextHash, inMinutes(30))).resolves.toBe(true);
    const attempts = await Promise.all([
      accounts.changePassword(session.userId, 'original-hash', 'changed-one'),
      accounts.changePassword(session.userId, 'original-hash', 'changed-two'),
    ]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    await expect(accounts.findPasswordHash(session.userId)).resolves.toBe(
      attempts[0] ? 'changed-one' : 'changed-two',
    );
    await expect(accounts.resetPassword(nextHash, 'old-link-hash', inMinutes(30))).resolves.toBe(
      false,
    );
  });
});

it('preserves existing credentials and sessions on upgrade and keeps revoked sessions dead on rollback', async () => {
  const db = await pgliteDb();
  try {
    const migrations = (await readMigrations()).filter(({ version }) => version <= '0004');
    await migrateUp(
      db,
      migrations.filter(({ version }) => version < '0004'),
    );
    await db.query(
      'INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)',
      [session.userId, email, 'An', 'legacy-hash'],
    );
    await db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
      hashToken('legacy-session'),
      session.userId,
      session.expiresAt,
    ]);
    await expect(migrateUp(db, migrations)).resolves.toEqual(['0004']);
    const sessions = new PostgresSessionStore(db);
    const accounts = new PostgresAccountRepository(db);
    await expect(accounts.findPasswordHash(session.userId)).resolves.toBe('legacy-hash');
    await expect(sessions.find('legacy-session')).resolves.toEqual(session);
    await expect(accounts.changePassword(session.userId, 'legacy-hash', 'new-hash')).resolves.toBe(
      true,
    );
    await expect(sessions.create('current-session', session, 1)).resolves.toBe(true);
    await expect(migrateDown(db, migrations)).resolves.toBe('0004');
    await expect(db.query('SELECT token_hash FROM sessions')).resolves.toEqual([
      { token_hash: hashToken('current-session') },
    ]);
    await expect(db.query('SELECT password_hash FROM users')).resolves.toEqual([
      { password_hash: 'new-hash' },
    ]);
  } finally {
    await db.close();
  }
});
