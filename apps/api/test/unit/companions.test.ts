import { describe, expect, it } from 'vitest';
import { PostgresAccountRepository } from '../../src/auth/accounts.js';
import { scoreCompanions } from '../../src/companions/matcher.js';
import {
  InMemoryCompanionRepository,
  PostgresCompanionRepository,
} from '../../src/companions/repository.js';
import { migrateDown, migrateUp, readMigrations } from '../../src/db/migrate.js';
import {
  EMPTY_USAGE,
  type ModelClient,
  type ModelGenerateRequest,
} from '../../src/plans/model-client.js';
import { migratedDb, pgliteDb } from '../support/pglite.js';

const NOW = new Date('2026-12-22T14:00:00+07:00');

describe('PostgresCompanionRepository', () => {
  it('supports opt-in, mutual blocks, and reports with migration 0011', async () => {
    const db = await migratedDb();
    try {
      const accounts = new PostgresAccountRepository(db);
      const companions = new PostgresCompanionRepository(db);

      await accounts.create({
        id: 'u-an',
        email: 'an@example.com',
        displayName: 'An',
        passwordHash: 'hash',
        role: 'traveler',
        createdAt: NOW,
      });
      await accounts.create({
        id: 'u-binh',
        email: 'binh@example.com',
        displayName: 'Binh',
        passwordHash: 'hash',
        role: 'traveler',
        createdAt: NOW,
      });
      await accounts.create({
        id: 'u-chi',
        email: 'chi@example.com',
        displayName: 'Chi',
        passwordHash: 'hash',
        role: 'traveler',
        createdAt: NOW,
      });

      await accounts.setInterests('u-binh', ['history', 'street_food']);
      await accounts.setInterests('u-chi', ['cafe']);

      expect(await companions.getOptIn('u-an')).toBe(false);
      expect(await companions.getOptIn('u-binh')).toBe(false);

      await companions.setOptIn('u-binh', true, NOW);
      expect(await companions.getOptIn('u-binh')).toBe(true);

      // Only Binh opted in; Chi did not; An (viewer) is excluded.
      const visibleToAn = await companions.listOptedInFor('u-an');
      expect(visibleToAn).toEqual([
        { userId: 'u-binh', displayName: 'Binh', interests: ['history', 'street_food'] },
      ]);

      // An blocks Binh -> Binh is excluded for An AND An is excluded for Binh.
      await companions.setOptIn('u-an', true, NOW);
      await companions.block('u-an', 'u-binh', NOW);
      expect(await companions.listOptedInFor('u-an')).toEqual([]);
      expect(await companions.listOptedInFor('u-binh')).toEqual([]);
      expect(await companions.listBlocks('u-an')).toEqual([
        { userId: 'u-binh', displayName: 'Binh', createdAt: NOW },
      ]);

      // Unblocking restores visibility.
      await companions.unblock('u-an', 'u-binh');
      expect((await companions.listOptedInFor('u-an')).map((c) => c.userId)).toEqual(['u-binh']);

      // Reports are stored newest first.
      await companions.createReport({
        id: 'cr-1',
        reporterId: 'u-an',
        reportedId: 'u-binh',
        reason: 'spam',
        note: 'First report',
        createdAt: NOW,
      });
      await companions.createReport({
        id: 'cr-2',
        reporterId: 'u-chi',
        reportedId: 'u-binh',
        reason: 'harassment',
        note: null,
        createdAt: new Date(NOW.getTime() + 1000),
      });
      const reports = await companions.listRecentReports(10);
      expect(reports.map((r) => r.id)).toEqual(['cr-2', 'cr-1']);
    } finally {
      await db.close();
    }
  }, 15_000);

  it('reverts 0011_companions cleanly with migrateDown', async () => {
    const db = await pgliteDb();
    try {
      const migrations = (await readMigrations()).filter(({ version }) => version <= '0011');
      await migrateUp(db, migrations);
      expect(await migrateDown(db, migrations)).toBe('0011');
      const [row] = await db.query<{ name: string | null }>(
        "SELECT to_regclass('companion_profiles')::text AS name",
      );
      expect(row?.name ?? null).toBeNull();
    } finally {
      await db.close();
    }
  }, 15_000);
});

describe('InMemoryCompanionRepository', () => {
  it('enforces opt-in and mutual blocks', async () => {
    const users = new Map([
      [
        'u-1',
        {
          id: 'u-1',
          email: 'a@example.com',
          displayName: 'An',
          role: 'traveler' as const,
          interests: ['history' as const],
          createdAt: NOW,
        },
      ],
      [
        'u-2',
        {
          id: 'u-2',
          email: 'b@example.com',
          displayName: 'Binh',
          role: 'traveler' as const,
          interests: ['cafe' as const],
          createdAt: NOW,
        },
      ],
    ]);
    const repo = new InMemoryCompanionRepository({
      findById: (id) => Promise.resolve(users.get(id) ?? null),
    });

    await repo.setOptIn('u-1', true, NOW);
    await repo.setOptIn('u-2', true, NOW);
    expect((await repo.listOptedInFor('u-1')).map((c) => c.userId)).toEqual(['u-2']);

    await repo.block('u-2', 'u-1', NOW);
    expect(await repo.listOptedInFor('u-1')).toEqual([]);
  });
});

describe('scoreCompanions', () => {
  const candidates = [
    {
      userId: 'u-binh-secret-id',
      displayName: 'Binh Secret Name',
      interests: ['history', 'street_food'] as const,
    },
    {
      userId: 'u-chi-secret-id',
      displayName: 'Chi Secret Name',
      interests: ['nightlife'] as const,
    },
  ];

  it('sends ONLY interests and opaque indexes to the model, never names or ids', async () => {
    const requests: ModelGenerateRequest[] = [];
    const fakeModel: ModelClient = {
      model: 'fake-model',
      generate(req) {
        requests.push(req);
        return Promise.resolve({
          content: JSON.stringify({
            scores: [
              { index: 0, score: 92, reason: 'Cùng thích lịch sử và ẩm thực đường phố.' },
              { index: 1, score: 35, reason: 'Ít sở thích chung nhưng có thể khám phá thêm.' },
            ],
          }),
          toolCalls: [],
          finishReason: 'stop',
          usage: EMPTY_USAGE,
          model: 'fake-model',
        });
      },
    };

    const scored = await scoreCompanions(['history', 'street_food'], candidates, {
      modelClient: fakeModel,
    });

    expect(requests).toHaveLength(1);
    const serialized = JSON.stringify(requests[0]?.messages);
    expect(serialized).not.toContain('Binh Secret Name');
    expect(serialized).not.toContain('Chi Secret Name');
    expect(serialized).not.toContain('u-binh-secret-id');
    expect(serialized).not.toContain('u-chi-secret-id');
    expect(serialized).toContain('history');
    expect(serialized).toContain('street_food');

    expect(scored[0]).toMatchObject({
      userId: 'u-binh-secret-id',
      matchScore: 92,
      matchSource: 'ai',
    });
    expect(scored[1]).toMatchObject({
      userId: 'u-chi-secret-id',
      matchScore: 35,
      matchSource: 'ai',
    });
  });

  it('falls back deterministically when modelClient is null or returns invalid JSON', async () => {
    const fallbackOnly = await scoreCompanions(['history'], candidates, { modelClient: null });
    expect(fallbackOnly.every((item) => item.matchSource === 'fallback')).toBe(true);
    expect(fallbackOnly[0]?.userId).toBe('u-binh-secret-id');
    expect(fallbackOnly[0]?.matchScore).toBeGreaterThan(fallbackOnly[1]?.matchScore ?? 0);

    const brokenModel: ModelClient = {
      model: 'broken-model',
      generate: () =>
        Promise.resolve({
          content: 'not valid json',
          toolCalls: [],
          finishReason: 'stop',
          usage: EMPTY_USAGE,
          model: 'broken-model',
        }),
    };
    const recovered = await scoreCompanions(['history'], candidates, { modelClient: brokenModel });
    expect(recovered.every((item) => item.matchSource === 'fallback')).toBe(true);
  });

  it('does not call the model when there are no candidates', async () => {
    let called = false;
    const fakeModel: ModelClient = {
      model: 'fake-model',
      generate() {
        called = true;
        throw new Error('should not be called');
      },
    };
    expect(await scoreCompanions(['history'], [], { modelClient: fakeModel })).toEqual([]);
    expect(called).toBe(false);
  });
});
