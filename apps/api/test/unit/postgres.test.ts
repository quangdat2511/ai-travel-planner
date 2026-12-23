import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashToken, PostgresSessionStore, type Role } from '../../src/auth/sessions.js';
import type { Db, SqlClient } from '../../src/db/db.js';
import { assertMigrated, migrateDown, migrateUp, readMigrations } from '../../src/db/migrate.js';
import { PostgresGroupRepository } from '../../src/groups/repository.js';
import { PostgresPlaceReviewRepository } from '../../src/places/reviews.js';
import { PostgresPostRepository } from '../../src/posts/repository.js';
import { PostgresUserPlaceRepository } from '../../src/users/user-places.js';
import { migratedDb, pgliteDb, tableNames } from '../support/pglite.js';

// The tables of migration 0001 and the Postgres repositories, on PGlite (no server, no network).

async function addUser(db: SqlClient, id: string, role: Role = 'traveler'): Promise<void> {
  await db.query(
    `INSERT INTO users (id, email, display_name, password_hash, role)
     VALUES ($1, $2, $3, 'not-a-real-hash', $4)`,
    [id, `${id}@example.test`, `User ${id}`, role],
  );
}

async function addGroup(db: SqlClient, id: string, ownerId: string): Promise<void> {
  await db.query('INSERT INTO groups (id, name, owner_id) VALUES ($1, $2, $3)', [
    id,
    `Group ${id}`,
    ownerId,
  ]);
}

async function addMember(db: SqlClient, groupId: string, userId: string): Promise<void> {
  await db.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [
    groupId,
    userId,
  ]);
}

async function addSession(
  db: SqlClient,
  token: string,
  userId: string,
  expiresAt: Date,
): Promise<void> {
  await db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    hashToken(token),
    userId,
    expiresAt,
  ]);
}

async function addUserPlace(
  db: SqlClient,
  userId: string,
  placeId: string,
  kind: 'visited' | 'want_to_go',
): Promise<void> {
  await db.query('INSERT INTO user_places (user_id, place_id, kind) VALUES ($1, $2, $3)', [
    userId,
    placeId,
    kind,
  ]);
}

let db: Db;

beforeAll(async () => {
  db = await migratedDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec('TRUNCATE users, sessions, groups, group_members, user_places CASCADE');
});

describe('migration 0001_initial', () => {
  it('creates, with 0002, 0003, 0006, 0009, 0010, 0011 and 0012, the tables of accounts, sessions, groups, invites, places, reviews, trips, plans, ops, reports, companions and posts', async () => {
    expect(await tableNames(db)).toEqual([
      'companion_blocks',
      'companion_profiles',
      'companion_reports',
      'group_invites',
      'group_members',
      'groups',
      'ops_alerts',
      'ops_logs',
      'ops_runs',
      'place_reviews',
      'plan_reports',
      'plans',
      'post_comments',
      'post_likes',
      'posts',
      'schema_migrations',
      'sessions',
      'trips',
      'user_places',
      'users',
    ]);
  });

  it('reverts to a database without its tables, and applies again', async () => {
    const scratch = await pgliteDb();
    try {
      const migrations = await readMigrations();
      await migrateUp(scratch, migrations);
      while ((await migrateDown(scratch, migrations)) !== null);
      expect(await tableNames(scratch)).toEqual(['schema_migrations']);
      await migrateUp(scratch, migrations);
      await expect(assertMigrated(scratch, migrations)).resolves.toBeUndefined();
    } finally {
      await scratch.close();
    }
  });

  it('refuses an id that the contract does not allow', async () => {
    await expect(addUser(db, 'User_1')).rejects.toThrow();
    await expect(addUser(db, 'u'.repeat(65))).rejects.toThrow();
    await addUser(db, 'u-1');
    await expect(addGroup(db, 'Group 1', 'u-1')).rejects.toThrow();
  });

  it('refuses a role outside the roles of the API', async () => {
    await expect(addUser(db, 'u-1', 'owner' as Role)).rejects.toThrow();
  });

  it('keeps one account per email, whatever the letter case', async () => {
    await addUser(db, 'u-1');
    await expect(
      db.query(
        `INSERT INTO users (id, email, display_name, password_hash)
         VALUES ('u-2', 'U-1@Example.Test', 'Other', 'not-a-real-hash')`,
      ),
    ).rejects.toThrow();
  });

  it('refuses an amount of money below zero', async () => {
    await addUser(db, 'u-1');
    await addGroup(db, 'g-1', 'u-1');
    await addMember(db, 'g-1', 'u-1');
    await expect(db.query("UPDATE groups SET budget_vnd = -1 WHERE id = 'g-1'")).rejects.toThrow();
    await expect(
      db.query("UPDATE group_members SET spending_cap_vnd = -1 WHERE group_id = 'g-1'"),
    ).rejects.toThrow();
    await db.query("UPDATE group_members SET spending_cap_vnd = 1500000 WHERE group_id = 'g-1'");
    const rows = await db.query<{ spending_cap_vnd: number }>(
      "SELECT spending_cap_vnd FROM group_members WHERE group_id = 'g-1'",
    );
    expect(rows).toEqual([{ spending_cap_vnd: 1_500_000 }]);
  });

  it('refuses a user place of another kind', async () => {
    await addUser(db, 'u-1');
    await expect(addUserPlace(db, 'u-1', 'p001', 'liked' as 'visited')).rejects.toThrow();
  });

  it('deletes the sessions, memberships and places of a deleted account', async () => {
    await addUser(db, 'u-1');
    await addUser(db, 'u-2');
    await addGroup(db, 'g-1', 'u-1');
    await addMember(db, 'g-1', 'u-1');
    await addMember(db, 'g-1', 'u-2');
    await addSession(db, 'token-of-u-2', 'u-2', new Date('2026-12-31T00:00:00+07:00'));
    await addUserPlace(db, 'u-2', 'p001', 'visited');
    await db.query("DELETE FROM users WHERE id = 'u-2'");
    const counts = await db.query<{ sessions: number; members: number; places: number }>(
      `SELECT (SELECT count(*)::int FROM sessions) AS sessions,
              (SELECT count(*)::int FROM group_members) AS members,
              (SELECT count(*)::int FROM user_places) AS places`,
    );
    expect(counts).toEqual([{ sessions: 0, members: 1, places: 0 }]);
  });
});

describe('hashToken', () => {
  it('is the SHA-256 of the token, in hex', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const token = 'a-session-token';
    expect(hashToken(token)).toBe(createHash('sha256').update(token).digest('hex'));
  });
});

describe('PostgresSessionStore', () => {
  const expiresAt = new Date('2026-12-13T22:00:00+07:00');

  it('finds the session of a token, with the role of its user', async () => {
    await addUser(db, 'u-1', 'admin');
    await addSession(db, 'token-a', 'u-1', expiresAt);
    expect(await new PostgresSessionStore(db).find('token-a')).toEqual({
      userId: 'u-1',
      role: 'admin',
      expiresAt,
    });
  });

  it('returns null for a token that it does not know', async () => {
    await addUser(db, 'u-1');
    await addSession(db, 'token-a', 'u-1', expiresAt);
    expect(await new PostgresSessionStore(db).find('token-b')).toBeNull();
    expect(await new PostgresSessionStore(db).find(hashToken('token-a'))).toBeNull();
  });

  it('returns an expired session as it is, so that the route refuses it', async () => {
    const past = new Date('2026-11-01T00:00:00+07:00');
    await addUser(db, 'u-1');
    await addSession(db, 'token-old', 'u-1', past);
    expect(await new PostgresSessionStore(db).find('token-old')).toEqual({
      userId: 'u-1',
      role: 'traveler',
      expiresAt: past,
    });
  });
});

describe('PostgresGroupRepository', () => {
  it('returns null when no group has the id', async () => {
    expect(await new PostgresGroupRepository(db).memberIds('g-none')).toBeNull();
  });

  it('returns the user ids of the members, in id order', async () => {
    for (const id of ['u-3', 'u-1', 'u-2']) await addUser(db, id);
    await addGroup(db, 'g-1', 'u-3');
    await addMember(db, 'g-1', 'u-3');
    await addMember(db, 'g-1', 'u-1');
    await addGroup(db, 'g-2', 'u-2');
    await addMember(db, 'g-2', 'u-2');
    expect(await new PostgresGroupRepository(db).memberIds('g-1')).toEqual(['u-1', 'u-3']);
  });

  it('returns an empty list for a group without members', async () => {
    await addUser(db, 'u-1');
    await addGroup(db, 'g-1', 'u-1');
    expect(await new PostgresGroupRepository(db).memberIds('g-1')).toEqual([]);
  });

  it('reads the id as a value, never as SQL', async () => {
    await addUser(db, 'u-1');
    await addGroup(db, 'g-1', 'u-1');
    await addMember(db, 'g-1', 'u-1');
    expect(await new PostgresGroupRepository(db).memberIds("x' OR '1'='1")).toBeNull();
  });
});

describe('PostgresUserPlaceRepository', () => {
  it('keeps the visited places and the want-to-go list apart, for each user', async () => {
    await addUser(db, 'u-1');
    await addUser(db, 'u-2');
    await addUserPlace(db, 'u-1', 'p001', 'visited');
    await addUserPlace(db, 'u-1', 'p002', 'visited');
    await addUserPlace(db, 'u-1', 'p003', 'want_to_go');
    await addUserPlace(db, 'u-2', 'p003', 'visited');
    const places = new PostgresUserPlaceRepository(db);
    expect(await places.visitedPlaceIds('u-1')).toEqual(new Set(['p001', 'p002']));
    expect(await places.wantToGoPlaceIds('u-1')).toEqual(new Set(['p003']));
    expect(await places.visitedPlaceIds('u-2')).toEqual(new Set(['p003']));
    expect(await places.wantToGoPlaceIds('u-2')).toEqual(new Set());
    expect(await places.visitedPlaceIds('u-none')).toEqual(new Set());
  });

  it('adds and removes want-to-go, checks in idempotently, and lists newest first', async () => {
    await addUser(db, 'u-1');
    const places = new PostgresUserPlaceRepository(db);
    const t1 = new Date('2026-12-22T07:00:00Z');
    const t2 = new Date('2026-12-22T08:00:00Z');
    const t3 = new Date('2026-12-22T09:00:00Z');

    const added1 = await places.addWantToGoPlace('u-1', 'p001', t1);
    expect(added1).toEqual({ placeId: 'p001', createdAt: t1 });
    // Idempotent add preserves the original timestamp.
    expect(await places.addWantToGoPlace('u-1', 'p001', t3)).toEqual({
      placeId: 'p001',
      createdAt: t1,
    });
    await places.addWantToGoPlace('u-1', 'p002', t2);
    expect(await places.listPlaces('u-1', 'want_to_go')).toEqual([
      { placeId: 'p002', createdAt: t2 },
      { placeId: 'p001', createdAt: t1 },
    ]);

    expect(await places.removeWantToGoPlace('u-1', 'p001')).toBe(true);
    expect(await places.removeWantToGoPlace('u-1', 'p001')).toBe(false);
    expect(await places.listPlaces('u-1', 'want_to_go')).toEqual([
      { placeId: 'p002', createdAt: t2 },
    ]);

    expect(await places.hasVisited('u-1', 'p001')).toBe(false);
    const visited = await places.checkInPlace('u-1', 'p001', t2);
    expect(visited).toEqual({ placeId: 'p001', createdAt: t2 });
    expect(await places.checkInPlace('u-1', 'p001', t3)).toEqual({
      placeId: 'p001',
      createdAt: t2,
    });
    expect(await places.hasVisited('u-1', 'p001')).toBe(true);
  });
});

describe('PostgresPlaceReviewRepository', () => {
  it('stores and updates 1-5 star reviews per user and place, and reverts 0010 cleanly', async () => {
    await addUser(db, 'u-1');
    await addUser(db, 'u-2');
    const reviews = new PostgresPlaceReviewRepository(db);
    const t1 = new Date('2026-12-22T07:00:00Z');
    const t2 = new Date('2026-12-22T08:00:00Z');

    const first = await reviews.upsert({
      id: 'rev-1',
      placeId: 'p001',
      userId: 'u-1',
      rating: 4,
      comment: 'Nice place',
      now: t1,
    });
    expect(first.created).toBe(true);
    expect(first.review).toEqual({
      id: 'rev-1',
      placeId: 'p001',
      authorId: 'u-1',
      authorDisplayName: 'User u-1',
      rating: 4,
      comment: 'Nice place',
      createdAt: t1,
      updatedAt: t1,
    });

    const updated = await reviews.upsert({
      id: 'rev-ignored',
      placeId: 'p001',
      userId: 'u-1',
      rating: 5,
      comment: null,
      now: t2,
    });
    expect(updated.created).toBe(false);
    expect(updated.review.id).toBe('rev-1');
    expect(updated.review.rating).toBe(5);
    expect(updated.review.comment).toBeNull();
    expect(updated.review.createdAt).toEqual(t1);
    expect(updated.review.updatedAt).toEqual(t2);

    await reviews.upsert({
      id: 'rev-2',
      placeId: 'p001',
      userId: 'u-2',
      rating: 3,
      comment: 'Okay',
      now: t1,
    });
    const list = await reviews.listByPlace('p001');
    expect(list.map((r) => r.id)).toEqual(['rev-1', 'rev-2']);

    // Verify 0010 down migration works cleanly on a scratch DB.
    const scratch = await pgliteDb();
    try {
      const migrations = (await readMigrations()).filter(({ version }) => version <= '0010');
      await migrateUp(scratch, migrations);
      await migrateDown(scratch, migrations);
      expect(await tableNames(scratch)).not.toContain('place_reviews');
      await migrateUp(scratch, migrations);
      expect(await tableNames(scratch)).toContain('place_reviews');
    } finally {
      await scratch.close();
    }
  }, 15_000);
});

describe('PostgresPostRepository', () => {
  it('stores moments, business ads, moderation, likes, comments and reverts 0012 cleanly', async () => {
    await addUser(db, 'u-1', 'traveler');
    await addUser(db, 'u-biz', 'business');
    await addUser(db, 'u-admin', 'admin');
    const posts = new PostgresPostRepository(db);
    const t1 = new Date('2026-12-23T07:00:00Z');
    const t2 = new Date('2026-12-23T08:00:00Z');

    const moment = await posts.create({
      id: 'post-1',
      authorId: 'u-1',
      kind: 'moment',
      status: 'approved',
      content: 'Buổi sáng ở Quận 1',
      placeId: 'p001',
      photoUrl: null,
      createdAt: t1,
    });
    expect(moment.status).toBe('approved');
    expect(moment.authorDisplayName).toBe('User u-1');

    const ad = await posts.create({
      id: 'post-2',
      authorId: 'u-biz',
      kind: 'ad',
      status: 'pending',
      content: 'Ưu đãi cuối tuần',
      placeId: null,
      photoUrl: 'https://example.com/ad.jpg',
      createdAt: t2,
    });
    expect(ad.status).toBe('pending');
    expect((await posts.list({ status: 'approved', limit: 50 }, 'u-1')).map((p) => p.id)).toEqual([
      'post-1',
    ]);

    const approved = await posts.moderate(
      'post-2',
      { status: 'approved', reviewedBy: 'u-admin', reviewedAt: t2, rejectionReason: null },
      'u-admin',
    );
    expect(approved?.status).toBe('approved');
    expect((await posts.list({ status: 'approved', limit: 50 }, 'u-1')).map((p) => p.id)).toEqual([
      'post-2',
      'post-1',
    ]);

    expect(await posts.like('post-2', 'u-1', t2)).toBe(1);
    expect(await posts.like('post-2', 'u-1', t2)).toBe(1);
    const fetched = await posts.findById('post-2', 'u-1');
    expect(fetched?.likedByMe).toBe(true);
    expect(fetched?.likeCount).toBe(1);

    const comment = await posts.createComment({
      id: 'cmt-1',
      postId: 'post-2',
      authorId: 'u-1',
      content: 'Hấp dẫn quá!',
      createdAt: t2,
    });
    expect(comment.authorDisplayName).toBe('User u-1');
    expect((await posts.listComments('post-2')).map((c) => c.id)).toEqual(['cmt-1']);
    expect((await posts.findById('post-2', 'u-1'))?.commentCount).toBe(1);

    expect(await posts.unlike('post-2', 'u-1')).toBe(0);
    expect(await posts.delete('post-2')).toBe(true);
    expect(await posts.findById('post-2', 'u-1')).toBeNull();

    const scratch = await pgliteDb();
    try {
      const migrations = (await readMigrations()).filter(({ version }) => version <= '0012');
      await migrateUp(scratch, migrations);
      await migrateDown(scratch, migrations);
      const tables = await tableNames(scratch);
      expect(tables).not.toContain('posts');
      expect(tables).not.toContain('post_likes');
      expect(tables).not.toContain('post_comments');
      await migrateUp(scratch, migrations);
      expect(await tableNames(scratch)).toContain('posts');
    } finally {
      await scratch.close();
    }
  }, 15_000);
});

describe('a restart', () => {
  it('keeps the accounts and the groups', { timeout: 60_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'atp-db-'));
    try {
      const migrations = await readMigrations();
      const before = await pgliteDb(dir);
      await migrateUp(before, migrations);
      await addUser(before, 'u-1');
      await addGroup(before, 'g-1', 'u-1');
      await addMember(before, 'g-1', 'u-1');
      await before.close();

      const after = await pgliteDb(dir);
      try {
        await expect(assertMigrated(after, migrations)).resolves.toBeUndefined();
        expect(await new PostgresGroupRepository(after).memberIds('g-1')).toEqual(['u-1']);
      } finally {
        await after.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
