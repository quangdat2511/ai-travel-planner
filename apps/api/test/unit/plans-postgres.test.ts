import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db, SqlClient } from '../../src/db/db.js';
import { migrateDown, migrateUp, readMigrations } from '../../src/db/migrate.js';
import {
  InMemoryPlanRepository,
  InMemoryTripRepository,
  PlanIdempotencyConflictError,
  PostgresPlanRepository,
  PostgresTripRepository,
  type PlanRepository,
  type TripRepository,
} from '../../src/plans/repository.js';
import {
  InMemoryReportRepository,
  PostgresReportRepository,
  type ReportRecord,
  type ReportRepository,
} from '../../src/reports/repository.js';
import { migratedDb, pgliteDb, tableNames } from '../support/pglite.js';

async function addUser(db: SqlClient, id: string): Promise<void> {
  await db.query(
    `INSERT INTO users (id, email, display_name, password_hash, role)
     VALUES ($1, $2, $3, 'not-a-real-hash', 'traveler')`,
    [id, `${id}@example.test`, `User ${id}`],
  );
}

async function addGroup(db: SqlClient, id: string, ownerId: string): Promise<void> {
  await db.query('INSERT INTO groups (id, name, owner_id) VALUES ($1, $2, $3)', [
    id,
    `Group ${id}`,
    ownerId,
  ]);
  await db.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [id, ownerId]);
}

describe('migration 0003_trips_and_plans and Postgres repositories', () => {
  let db: Db;
  let trips: PostgresTripRepository;
  let plans: PostgresPlanRepository;

  beforeAll(async () => {
    db = await migratedDb();
    trips = new PostgresTripRepository(db);
    plans = new PostgresPlanRepository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec('TRUNCATE plans, trips, group_members, groups, users RESTART IDENTITY CASCADE');
    await addUser(db, 'u-linh');
    await addUser(db, 'u-an');
    await addGroup(db, 'g-weekend', 'u-linh');
  });

  it('creates trips and plans and enforces draft privacy and idempotency', async () => {
    const t0 = new Date('2026-12-08T07:00:00Z');
    const trip = await trips.create({
      id: 't-1',
      groupId: 'g-weekend',
      title: 'Saigon Weekend',
      startDate: '2026-12-12',
      endDate: '2026-12-13',
      createdBy: 'u-linh',
      createdAt: t0,
    });
    expect(await trips.findById('t-1')).toEqual(trip);
    expect(await trips.listByGroup('g-weekend')).toEqual([trip]);

    const proposed = await plans.create({
      id: 'p-1',
      tripId: 't-1',
      groupId: 'g-weekend',
      createdBy: 'u-linh',
      prompt: 'Street food',
      idempotencyKey: 'idem-1',
      requestHash: 'hash-1',
      proposedPlaces: [{ placeId: 'banh-mi-anh', reason: 'Popular' }],
      dayFrame: 'Morning food',
      warnings: [],
      createdAt: t0,
    });

    expect(await plans.findByIdempotencyKey('t-1', 'u-linh', 'idem-1')).toEqual(proposed);
    expect(await plans.findByIdempotencyKey('t-1', 'u-an', 'idem-1')).toBeNull();
    await expect(
      plans.create({
        id: 'p-1-dup',
        tripId: 't-1',
        groupId: 'g-weekend',
        createdBy: 'u-linh',
        prompt: 'Street food',
        idempotencyKey: 'idem-1',
        requestHash: 'hash-1',
        proposedPlaces: [{ placeId: 'banh-mi-anh', reason: 'Popular' }],
        dayFrame: 'Morning food',
        warnings: [],
        createdAt: t0,
      }),
    ).rejects.toThrow(PlanIdempotencyConflictError);
    expect(await plans.listVisibleForUser('t-1', 'u-linh')).toHaveLength(1);
    expect(await plans.listVisibleForUser('t-1', 'u-an')).toEqual([]);

    const schedule = {
      days: [
        {
          date: '2026-12-12',
          stops: [{ placeId: 'banh-mi-anh', arrive: '08:00', leave: '09:00', items: [] }],
        },
      ],
    };
    const cost = {
      perMember: [{ memberId: 'u-linh', totalVnd: 0 }],
      totalVnd: 0,
      stops: [
        {
          dayIndex: 0,
          stopIndex: 0,
          date: '2026-12-12',
          placeId: 'banh-mi-anh',
          perMember: [{ memberId: 'u-linh', totalVnd: 0 }],
          totalVnd: 0,
        },
      ],
    };

    const draft = await plans.confirmPlaces('p-1', {
      pinnedPlaceIds: ['banh-mi-anh'],
      removedPlaceIds: [],
      schedule,
      cost,
      warnings: [],
      updatedAt: new Date('2026-12-08T07:05:00Z'),
    });
    expect(draft?.status).toBe('draft');
    expect(await plans.listVisibleForUser('t-1', 'u-an')).toEqual([]);

    const changed = {
      days: [
        {
          date: '2026-12-12',
          stops: [{ placeId: 'banh-mi-anh', arrive: '08:30', leave: '09:00', items: [] }],
        },
      ],
    };
    const edit = { schedule: changed, cost, updatedAt: new Date('2026-12-08T07:06:00Z') };
    const savedAt = new Date('2026-12-08T07:10:00Z');
    expect((await plans.editDraft('p-1', edit))?.schedule).toEqual(changed);
    expect(
      await plans.save('p-1', { schedule, cost, savedAt, expectedSchedule: schedule }),
    ).toBeNull();
    expect(await plans.listVisibleForUser('t-1', 'u-an')).toEqual([]);

    const saved = await plans.save('p-1', {
      schedule,
      cost,
      savedAt,
      expectedSchedule: changed,
    });
    expect(saved?.status).toBe('saved');
    expect(await plans.editDraft('p-1', edit)).toBeNull();
    expect(await plans.save('p-1', { schedule: changed, cost, savedAt })).toBeNull();
    expect(await plans.listVisibleForUser('t-1', 'u-an')).toEqual([saved]);
  });

  it('preserves budget after a failed confirmation and prevents concurrent or expired reuse', async () => {
    const now = new Date('2026-12-08T07:00:00Z');
    const until = new Date(now.getTime() + 90_000);
    const nextUntil = new Date(until.getTime() + 90_000);
    const trip = await trips.create({
      id: 't-budget',
      groupId: 'g-weekend',
      title: 'Saigon Weekend',
      startDate: '2026-12-12',
      endDate: '2026-12-13',
      createdBy: 'u-linh',
      createdAt: now,
    });
    const proposalUsage = { toolCalls: 8, repairRounds: 1, elapsedMs: 60_000 };
    const plan = await plans.create({
      id: 'p-budget',
      tripId: trip.id,
      groupId: trip.groupId,
      createdBy: trip.createdBy,
      prompt: null,
      idempotencyKey: null,
      requestHash: null,
      proposedPlaces: [{ placeId: 'banh-mi-anh', reason: 'Popular' }],
      dayFrame: null,
      warnings: [],
      createdAt: now,
      agentUsage: proposalUsage,
    });

    const attempts = await Promise.all([
      plans.reserveConfirmation(plan.id, now, until),
      plans.reserveConfirmation(plan.id, now, until),
    ]);
    expect(attempts.filter((attempt) => attempt === null)).toHaveLength(1);
    expect(attempts.find((attempt) => attempt !== null)?.agentUsage).toEqual(proposalUsage);

    const retryUsage = { toolCalls: 10, repairRounds: 2, elapsedMs: 70_000 };
    await plans.releaseConfirmation(plan.id, until, retryUsage);
    const reopened = new PostgresPlanRepository(db);
    expect((await reopened.reserveConfirmation(plan.id, now, until))?.agentUsage).toEqual(
      retryUsage,
    );

    expect(await reopened.reserveConfirmation(plan.id, until, nextUntil)).toMatchObject({
      agentUsage: null,
      confirmationUntil: nextUntil,
    });
    await plans.releaseConfirmation(plan.id, until, retryUsage);
    expect(await reopened.findById(plan.id)).toMatchObject({
      agentUsage: null,
      confirmationUntil: nextUntil,
    });
  });

  it('stores the mode: an agent plan starts proposed, a manual plan starts as an empty draft', async () => {
    const t0 = new Date('2026-12-08T07:00:00Z');
    await trips.create({
      id: 't-mode',
      groupId: 'g-weekend',
      title: 'Saigon Weekend',
      startDate: '2026-12-12',
      endDate: '2026-12-13',
      createdBy: 'u-linh',
      createdAt: t0,
    });
    const base = {
      tripId: 't-mode',
      groupId: 'g-weekend',
      createdBy: 'u-linh',
      prompt: null,
      idempotencyKey: null,
      requestHash: null,
      dayFrame: null,
      warnings: [],
      createdAt: t0,
    };
    const agentPlan = await plans.create({
      ...base,
      id: 'p-agent',
      proposedPlaces: [{ placeId: 'banh-mi-anh', reason: 'Popular' }],
    });
    const manualPlan = await plans.create({
      ...base,
      id: 'p-manual',
      mode: 'manual',
      proposedPlaces: [],
    });

    expect(agentPlan).toMatchObject({ status: 'proposed', mode: 'agent' });
    expect(manualPlan).toMatchObject({ status: 'draft', mode: 'manual', schedule: null });
    expect(await plans.findById('p-manual')).toEqual(manualPlan);
    const edited = await plans.editDraft('p-manual', {
      schedule: { days: [{ date: '2026-12-12', stops: [] }] },
      cost: null,
      updatedAt: new Date('2026-12-08T07:05:00Z'),
    });
    expect(edited?.mode).toBe('manual');
  });

  it('reverts 0007_plan_mode with migrateDown, and the plans of agent mode stay', async () => {
    const tempDb = await pgliteDb();
    try {
      const migrations = await readMigrations();
      // Up to 0007 only, so that migrateDown below reverts 0007 and not a later migration.
      await migrateUp(
        tempDb,
        migrations.filter(({ version }) => version <= '0007'),
      );
      expect(await columnNames(tempDb, 'plans')).toContain('mode');
      expect(await migrateDown(tempDb, migrations)).toBe('0007');
      expect(await columnNames(tempDb, 'plans')).not.toContain('mode');
      expect(await tableNames(tempDb)).toContain('plans');
    } finally {
      await tempDb.close();
    }
  });

  it('writes a plan only from its current revision (Postgres)', async () => {
    await revisionCases(trips, plans);
  });

  it('reverts 0008_plan_revision with migrateDown', async () => {
    const tempDb = await pgliteDb();
    try {
      const migrations = await readMigrations();
      await migrateUp(
        tempDb,
        migrations.filter(({ version }) => version <= '0008'),
      );
      expect(await columnNames(tempDb, 'plans')).toEqual(
        expect.arrayContaining(['revision', 'updated_by']),
      );
      expect(await migrateDown(tempDb, migrations)).toBe('0008');
      const columns = await columnNames(tempDb, 'plans');
      expect(columns).not.toContain('revision');
      expect(columns).not.toContain('updated_by');
      expect(columns).toContain('mode');
    } finally {
      await tempDb.close();
    }
  });

  it('stores reports of a plan and lists them (Postgres)', async () => {
    await reportCases(trips, plans, new PostgresReportRepository(db));
  });

  it('reverts 0009_plan_reports with migrateDown', async () => {
    const tempDb = await pgliteDb();
    try {
      const migrations = await readMigrations();
      await migrateUp(
        tempDb,
        migrations.filter(({ version }) => version <= '0009'),
      );
      expect(await tableNames(tempDb)).toContain('plan_reports');
      expect(await migrateDown(tempDb, migrations)).toBe('0009');
      expect(await tableNames(tempDb)).not.toContain('plan_reports');
      expect(await tableNames(tempDb)).toContain('plans');
    } finally {
      await tempDb.close();
    }
  });

  it('reverts 0003_trips_and_plans cleanly with migrateDown', async () => {
    const tempDb = await pgliteDb();
    try {
      const migrations = await readMigrations();
      await migrateUp(
        tempDb,
        migrations.filter(({ version }) => version <= '0003'),
      );
      expect(await tableNames(tempDb)).toContain('trips');
      expect(await tableNames(tempDb)).toContain('plans');
      const reverted = await migrateDown(tempDb, migrations);
      expect(reverted).toBe('0003');
      expect(await tableNames(tempDb)).not.toContain('trips');
      expect(await tableNames(tempDb)).not.toContain('plans');
    } finally {
      await tempDb.close();
    }
  });
});

async function columnNames(db: Db, table: string): Promise<string[]> {
  const rows = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
    [table],
  );
  return rows.map((row) => row.column_name);
}

// Ensure pgliteDb import is not unused if needed.
export { pgliteDb };

describe('in-memory plan repository', () => {
  it('stores reports of a plan and lists them (in memory)', async () => {
    await reportCases(
      new InMemoryTripRepository(),
      new InMemoryPlanRepository(),
      new InMemoryReportRepository(),
    );
  });

  it('writes a plan only from its current revision (in memory)', async () => {
    await revisionCases(new InMemoryTripRepository(), new InMemoryPlanRepository());
  });

  it('rejects duplicate Idempotency-Key for the same trip and user (in memory)', async () => {
    const repo = new InMemoryPlanRepository();
    const t0 = new Date('2026-12-08T07:00:00Z');
    await repo.create({
      id: 'p-idem-1',
      tripId: 't-1',
      groupId: 'g-weekend',
      createdBy: 'u-linh',
      prompt: 'Street food',
      idempotencyKey: 'idem-dup',
      requestHash: 'hash-1',
      proposedPlaces: [],
      dayFrame: null,
      warnings: [],
      createdAt: t0,
    });
    await expect(
      repo.create({
        id: 'p-idem-2',
        tripId: 't-1',
        groupId: 'g-weekend',
        createdBy: 'u-linh',
        prompt: 'Street food',
        idempotencyKey: 'idem-dup',
        requestHash: 'hash-1',
        proposedPlaces: [],
        dayFrame: null,
        warnings: [],
        createdAt: t0,
      }),
    ).rejects.toThrow(PlanIdempotencyConflictError);
  });
});

/** docs/contract/plans.md, Plan and section 5.8: each write adds 1, a stale write changes nothing. */
async function revisionCases(trips: TripRepository, plans: PlanRepository): Promise<void> {
  const t0 = new Date('2026-12-08T07:00:00Z');
  await trips.create({
    id: 't-rev',
    groupId: 'g-weekend',
    title: 'Saigon Weekend',
    startDate: '2026-12-12',
    endDate: '2026-12-13',
    createdBy: 'u-linh',
    createdAt: t0,
  });
  const created = await plans.create({
    id: 'p-rev',
    tripId: 't-rev',
    groupId: 'g-weekend',
    createdBy: 'u-linh',
    mode: 'manual',
    prompt: null,
    idempotencyKey: null,
    requestHash: null,
    proposedPlaces: [],
    dayFrame: null,
    warnings: [],
    createdAt: t0,
  });
  expect(created).toMatchObject({ revision: 1, updatedBy: 'u-linh' });

  const schedule = { days: [{ date: '2026-12-12', stops: [] }] };
  const at = (minute: number) => new Date(t0.getTime() + minute * 60_000);
  expect(
    await plans.editDraft('p-rev', { schedule, cost: null, updatedAt: at(1), expectedRevision: 2 }),
  ).toBeNull();
  const edited = await plans.editDraft('p-rev', {
    schedule,
    cost: null,
    updatedAt: at(1),
    expectedRevision: 1,
  });
  expect(edited?.revision).toBe(2);
  const unchecked = await plans.editDraft('p-rev', { schedule, cost: null, updatedAt: at(2) });
  expect(unchecked?.revision).toBe(3);

  const cost = { perMember: [], totalVnd: 0, stops: [] };
  const saved = await plans.save('p-rev', { schedule, cost, savedAt: at(3) });
  expect(saved).toMatchObject({ status: 'saved', revision: 4 });
  expect(await plans.editDraft('p-rev', { schedule, cost: null, updatedAt: at(4) })).toBeNull();

  const groupEdit = {
    schedule: { days: [{ date: '2026-12-13', stops: [] }] },
    cost,
    updatedAt: at(5),
    updatedBy: 'u-an',
  };
  expect(await plans.editSaved('p-rev', { ...groupEdit, expectedRevision: 3 })).toBeNull();
  expect(await plans.findById('p-rev')).toEqual(saved);
  const byAn = await plans.editSaved('p-rev', { ...groupEdit, expectedRevision: 4 });
  expect(byAn).toMatchObject({
    status: 'saved',
    revision: 5,
    updatedBy: 'u-an',
    schedule: groupEdit.schedule,
    savedAt: saved?.savedAt,
  });
  expect(await plans.editSaved('p-rev', { ...groupEdit, expectedRevision: 4 })).toBeNull();
  expect(await plans.findById('p-rev')).toEqual(byAn);
}

/** docs/contract/reports.md: a plan's reports oldest first, all reports newest first. */
async function reportCases(
  trips: TripRepository,
  plans: PlanRepository,
  reports: ReportRepository,
): Promise<void> {
  const t0 = new Date('2026-12-08T07:00:00Z');
  await trips.create({
    id: 't-rep',
    groupId: 'g-weekend',
    title: 'Saigon Weekend',
    startDate: '2026-12-12',
    endDate: '2026-12-13',
    createdBy: 'u-linh',
    createdAt: t0,
  });
  for (const id of ['p-rep-1', 'p-rep-2']) {
    await plans.create({
      id,
      tripId: 't-rep',
      groupId: 'g-weekend',
      createdBy: 'u-linh',
      mode: 'manual',
      prompt: null,
      idempotencyKey: null,
      requestHash: null,
      proposedPlaces: [],
      dayFrame: null,
      warnings: [],
      createdAt: t0,
    });
  }
  const base: Omit<ReportRecord, 'id' | 'planId' | 'createdAt'> = {
    tripId: 't-rep',
    groupId: 'g-weekend',
    reporterId: 'u-an',
    dayIndex: 0,
    stopIndex: 1,
    date: '2026-12-12',
    placeId: 'banh-mi-anh',
    arrive: '08:00',
    leave: '09:00',
    reason: 'wrong_price',
    note: null,
    runId: 'p-rep-1.build.0a1b2c3d',
    planRevision: 3,
  };
  const at = (minute: number) => new Date(t0.getTime() + minute * 60_000);
  const second = await reports.create({ ...base, id: 'r-2', planId: 'p-rep-1', createdAt: at(2) });
  const first = await reports.create({
    ...base,
    id: 'r-1',
    planId: 'p-rep-1',
    note: 'Bánh mì giá 30.000 ₫',
    createdAt: at(1),
  });
  const other = await reports.create({
    ...base,
    id: 'r-3',
    planId: 'p-rep-2',
    runId: null,
    createdAt: at(3),
  });
  expect(first).toMatchObject({ id: 'r-1', note: 'Bánh mì giá 30.000 ₫', createdAt: at(1) });
  expect(await reports.listForPlan('p-rep-1')).toEqual([first, second]);
  expect(await reports.listForPlan('p-none')).toEqual([]);
  expect(await reports.listRecent(10)).toEqual([other, second, first]);
  expect(await reports.listRecent(2)).toEqual([other, second]);
}
