import { isDeepStrictEqual } from 'node:util';
import type { Db } from '../db/db.js';
import type { AgentUsage, ProposedPlace } from './agent.js';
import type { CostBreakdown } from './cost.js';
import type { Plan } from './schedule.js';

export type PlanStatus = 'proposed' | 'draft' | 'saved';

export interface Trip {
  id: string;
  groupId: string;
  title: string;
  startDate: string;
  endDate: string;
  createdBy: string;
  createdAt: Date;
}

export interface CreateTripInput {
  id: string;
  groupId: string;
  title: string;
  startDate: string;
  endDate: string;
  createdBy: string;
  createdAt: Date;
}

export type PlanMode = 'agent' | 'manual';

export interface PlanRecord {
  id: string;
  tripId: string;
  groupId: string;
  createdBy: string;
  status: PlanStatus;
  mode: PlanMode;
  /** 1 at creation. Each write adds 1 (docs/contract/plans.md, Plan). */
  revision: number;
  /** The member whose write made the current revision. */
  updatedBy: string;
  prompt: string | null;
  idempotencyKey: string | null;
  requestHash: string | null;
  proposedPlaces: readonly ProposedPlace[];
  dayFrame: string | null;
  pinnedPlaceIds: readonly string[];
  removedPlaceIds: readonly string[];
  schedule: Plan | null;
  cost: CostBreakdown | null;
  warnings: readonly string[];
  agentUsage: AgentUsage | null;
  confirmationUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
  savedAt: Date | null;
}

export interface CreatePlanInput {
  agentUsage?: AgentUsage;
  /** Default `agent`. A manual plan starts as a `draft` with no schedule. */
  mode?: PlanMode;
  id: string;
  tripId: string;
  groupId: string;
  createdBy: string;
  prompt: string | null;
  idempotencyKey: string | null;
  requestHash: string | null;
  proposedPlaces: readonly ProposedPlace[];
  dayFrame: string | null;
  warnings: readonly string[];
  createdAt: Date;
}

export interface ConfirmPlacesUpdate {
  confirmationUntil?: Date;
  pinnedPlaceIds: readonly string[];
  removedPlaceIds: readonly string[];
  schedule: Plan;
  cost: CostBreakdown | null;
  warnings: readonly string[];
  updatedAt: Date;
}

export interface EditDraftUpdate {
  schedule: Plan;
  cost: CostBreakdown | null;
  updatedAt: Date;
  /** When given, the write happens only if the plan is still at this revision. */
  expectedRevision?: number;
}

export interface EditSavedUpdate {
  schedule: Plan;
  cost: CostBreakdown;
  updatedAt: Date;
  updatedBy: string;
  /** The write happens only if the saved plan is still at this revision. */
  expectedRevision: number;
}

export interface SavePlanUpdate {
  schedule: Plan;
  cost: CostBreakdown;
  savedAt: Date;
  expectedSchedule?: Plan;
}

export interface TripRepository {
  create(input: CreateTripInput): Promise<Trip>;
  findById(id: string): Promise<Trip | null>;
  listByGroup(groupId: string): Promise<Trip[]>;
}

export interface PlanRepository {
  create(input: CreatePlanInput): Promise<PlanRecord>;
  findById(id: string): Promise<PlanRecord | null>;
  findByIdempotencyKey(
    tripId: string,
    createdBy: string,
    idempotencyKey: string,
  ): Promise<PlanRecord | null>;
  listVisibleForUser(tripId: string, userId: string): Promise<PlanRecord[]>;
  reserveConfirmation(id: string, now: Date, until: Date): Promise<PlanRecord | null>;
  releaseConfirmation(id: string, until: Date, agentUsage: AgentUsage): Promise<void>;
  confirmPlaces(id: string, update: ConfirmPlacesUpdate): Promise<PlanRecord | null>;
  editDraft(id: string, update: EditDraftUpdate): Promise<PlanRecord | null>;
  save(id: string, update: SavePlanUpdate): Promise<PlanRecord | null>;
  /** Editing together: writes a saved schedule only if `expectedRevision` is still current. */
  editSaved(id: string, update: EditSavedUpdate): Promise<PlanRecord | null>;
}

export class InMemoryTripRepository implements TripRepository {
  private readonly trips = new Map<string, Trip>();

  create(input: CreateTripInput): Promise<Trip> {
    const trip: Trip = { ...input, createdAt: new Date(input.createdAt) };
    this.trips.set(trip.id, trip);
    return Promise.resolve({ ...trip, createdAt: new Date(trip.createdAt) });
  }

  findById(id: string): Promise<Trip | null> {
    const trip = this.trips.get(id);
    return Promise.resolve(
      trip === undefined ? null : { ...trip, createdAt: new Date(trip.createdAt) },
    );
  }

  listByGroup(groupId: string): Promise<Trip[]> {
    return Promise.resolve(
      [...this.trips.values()]
        .filter((t) => t.groupId === groupId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((t) => ({ ...t, createdAt: new Date(t.createdAt) })),
    );
  }
}

export class PlanIdempotencyConflictError extends Error {
  constructor() {
    super('A plan with this Idempotency-Key already exists.');
    this.name = 'PlanIdempotencyConflictError';
  }
}

export function isPlanIdempotencyConflictError(error: unknown): boolean {
  if (error instanceof PlanIdempotencyConflictError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const pgError = error as { code?: unknown; constraint?: unknown };
  return (
    pgError.code === '23505' &&
    (pgError.constraint === undefined || pgError.constraint === 'plans_idempotency_idx')
  );
}

export class InMemoryPlanRepository implements PlanRepository {
  private readonly plans = new Map<string, PlanRecord>();

  create(input: CreatePlanInput): Promise<PlanRecord> {
    if (input.idempotencyKey !== null) {
      for (const existing of this.plans.values()) {
        if (
          existing.tripId === input.tripId &&
          existing.createdBy === input.createdBy &&
          existing.idempotencyKey === input.idempotencyKey
        ) {
          return Promise.reject(new PlanIdempotencyConflictError());
        }
      }
    }
    const record: PlanRecord = {
      id: input.id,
      tripId: input.tripId,
      groupId: input.groupId,
      createdBy: input.createdBy,
      status: input.mode === 'manual' ? 'draft' : 'proposed',
      mode: input.mode ?? 'agent',
      revision: 1,
      updatedBy: input.createdBy,
      prompt: input.prompt,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      proposedPlaces: [...input.proposedPlaces],
      dayFrame: input.dayFrame,
      pinnedPlaceIds: [],
      removedPlaceIds: [],
      schedule: null,
      cost: null,
      warnings: [...input.warnings],
      agentUsage: input.agentUsage === undefined ? null : { ...input.agentUsage },
      confirmationUntil: null,
      createdAt: new Date(input.createdAt),
      updatedAt: new Date(input.createdAt),
      savedAt: null,
    };
    this.plans.set(record.id, record);
    return Promise.resolve(clonePlan(record));
  }

  findById(id: string): Promise<PlanRecord | null> {
    const plan = this.plans.get(id);
    return Promise.resolve(plan === undefined ? null : clonePlan(plan));
  }

  findByIdempotencyKey(
    tripId: string,
    createdBy: string,
    idempotencyKey: string,
  ): Promise<PlanRecord | null> {
    for (const plan of this.plans.values()) {
      if (
        plan.tripId === tripId &&
        plan.createdBy === createdBy &&
        plan.idempotencyKey === idempotencyKey
      ) {
        return Promise.resolve(clonePlan(plan));
      }
    }
    return Promise.resolve(null);
  }

  listVisibleForUser(tripId: string, userId: string): Promise<PlanRecord[]> {
    return Promise.resolve(
      [...this.plans.values()]
        .filter((p) => p.tripId === tripId && (p.status === 'saved' || p.createdBy === userId))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clonePlan),
    );
  }

  reserveConfirmation(id: string, now: Date, until: Date): Promise<PlanRecord | null> {
    const plan = this.plans.get(id);
    if (plan?.status !== 'proposed') return Promise.resolve(null);
    if (plan.confirmationUntil !== null) {
      if (plan.confirmationUntil > now) return Promise.resolve(null);
      // A crashed worker may have spent the remainder. Never give that budget out again.
      plan.agentUsage = null;
    }
    plan.confirmationUntil = new Date(until);
    return Promise.resolve(clonePlan(plan));
  }

  releaseConfirmation(id: string, until: Date, agentUsage: AgentUsage): Promise<void> {
    const plan = this.plans.get(id);
    if (plan?.confirmationUntil?.getTime() === until.getTime()) {
      plan.confirmationUntil = null;
      plan.agentUsage = { ...agentUsage };
    }
    return Promise.resolve();
  }

  confirmPlaces(id: string, update: ConfirmPlacesUpdate): Promise<PlanRecord | null> {
    const plan = this.plans.get(id);
    if (
      plan?.status !== 'proposed' ||
      plan.confirmationUntil?.getTime() !== update.confirmationUntil?.getTime()
    ) {
      return Promise.resolve(null);
    }
    plan.status = 'draft';
    plan.confirmationUntil = null;
    plan.pinnedPlaceIds = [...update.pinnedPlaceIds];
    plan.removedPlaceIds = [...update.removedPlaceIds];
    plan.schedule = structuredClone(update.schedule);
    plan.cost = update.cost === null ? null : structuredClone(update.cost);
    plan.warnings = [...update.warnings];
    plan.updatedAt = new Date(update.updatedAt);
    plan.revision += 1;
    return Promise.resolve(clonePlan(plan));
  }

  editDraft(id: string, update: EditDraftUpdate): Promise<PlanRecord | null> {
    const plan = this.plans.get(id);
    if (plan?.status !== 'draft') return Promise.resolve(null);
    if (update.expectedRevision !== undefined && plan.revision !== update.expectedRevision) {
      return Promise.resolve(null);
    }
    plan.schedule = structuredClone(update.schedule);
    plan.cost = update.cost === null ? null : structuredClone(update.cost);
    plan.updatedAt = new Date(update.updatedAt);
    plan.revision += 1;
    return Promise.resolve(clonePlan(plan));
  }

  editSaved(id: string, update: EditSavedUpdate): Promise<PlanRecord | null> {
    const plan = this.plans.get(id);
    if (plan?.status !== 'saved' || plan.revision !== update.expectedRevision) {
      return Promise.resolve(null);
    }
    plan.schedule = structuredClone(update.schedule);
    plan.cost = structuredClone(update.cost);
    plan.updatedAt = new Date(update.updatedAt);
    plan.updatedBy = update.updatedBy;
    plan.revision += 1;
    return Promise.resolve(clonePlan(plan));
  }

  save(id: string, update: SavePlanUpdate): Promise<PlanRecord | null> {
    const plan = this.plans.get(id);
    if (plan?.status !== 'draft') return Promise.resolve(null);
    if (
      update.expectedSchedule !== undefined &&
      !isDeepStrictEqual(plan.schedule, update.expectedSchedule)
    )
      return Promise.resolve(null);
    plan.status = 'saved';
    plan.schedule = structuredClone(update.schedule);
    plan.cost = structuredClone(update.cost);
    plan.warnings = [];
    plan.updatedAt = new Date(update.savedAt);
    plan.savedAt = new Date(update.savedAt);
    plan.revision += 1;
    return Promise.resolve(clonePlan(plan));
  }
}

function clonePlan(plan: PlanRecord): PlanRecord {
  return {
    ...plan,
    proposedPlaces: plan.proposedPlaces.map((p) => ({ ...p })),
    pinnedPlaceIds: [...plan.pinnedPlaceIds],
    removedPlaceIds: [...plan.removedPlaceIds],
    schedule: plan.schedule === null ? null : structuredClone(plan.schedule),
    cost: plan.cost === null ? null : structuredClone(plan.cost),
    warnings: [...plan.warnings],
    agentUsage: plan.agentUsage === null ? null : { ...plan.agentUsage },
    confirmationUntil: plan.confirmationUntil === null ? null : new Date(plan.confirmationUntil),
    createdAt: new Date(plan.createdAt),
    updatedAt: new Date(plan.updatedAt),
    savedAt: plan.savedAt === null ? null : new Date(plan.savedAt),
  };
}

interface TripRow {
  id: string;
  group_id: string;
  title: string;
  start_date: string;
  end_date: string;
  created_by: string;
  created_at: Date;
}

interface PlanRow {
  id: string;
  trip_id: string;
  group_id: string;
  created_by: string;
  status: PlanStatus;
  mode: PlanMode;
  revision: number;
  updated_by: string;
  prompt: string | null;
  idempotency_key: string | null;
  request_hash: string | null;
  proposed_places: ProposedPlace[] | string;
  day_frame: string | null;
  pinned_place_ids: string[];
  removed_place_ids: string[];
  schedule: Plan | string | null;
  cost: CostBreakdown | string | null;
  warnings: string[];
  agent_usage: AgentUsage | string | null;
  confirmation_until: Date | null;
  created_at: Date;
  updated_at: Date;
  saved_at: Date | null;
}

const PLAN_COLUMNS = `id, trip_id, group_id, created_by, status, mode, revision, updated_by, prompt, idempotency_key, request_hash,
  proposed_places, day_frame, pinned_place_ids, removed_place_ids, schedule, cost, warnings,
  agent_usage, confirmation_until, created_at, updated_at, saved_at`;

export class PostgresTripRepository implements TripRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreateTripInput): Promise<Trip> {
    const rows = await this.db.query<TripRow>(
      `INSERT INTO trips (id, group_id, title, start_date, end_date, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, group_id, title, start_date, end_date, created_by, created_at`,
      [
        input.id,
        input.groupId,
        input.title,
        input.startDate,
        input.endDate,
        input.createdBy,
        input.createdAt,
      ],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('INSERT INTO trips returned no row');
    return toTrip(row);
  }

  async findById(id: string): Promise<Trip | null> {
    const rows = await this.db.query<TripRow>(
      `SELECT id, group_id, title, start_date, end_date, created_by, created_at
       FROM trips WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toTrip(rows[0]);
  }

  async listByGroup(groupId: string): Promise<Trip[]> {
    const rows = await this.db.query<TripRow>(
      `SELECT id, group_id, title, start_date, end_date, created_by, created_at
       FROM trips WHERE group_id = $1 ORDER BY created_at ASC`,
      [groupId],
    );
    return rows.map(toTrip);
  }
}

export class PostgresPlanRepository implements PlanRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreatePlanInput): Promise<PlanRecord> {
    let rows: PlanRow[];
    try {
      rows = await this.db.query<PlanRow>(
        `INSERT INTO plans (
           id, trip_id, group_id, created_by, status, prompt, idempotency_key, request_hash,
           proposed_places, day_frame, warnings, created_at, updated_at, agent_usage, mode, updated_by
         )
         VALUES ($1, $2, $3, $4, $13, $5, $6, $7, $8::jsonb, $9, $10, $11, $11, $12::jsonb, $14, $4)
         RETURNING ${PLAN_COLUMNS}`,
        [
          input.id,
          input.tripId,
          input.groupId,
          input.createdBy,
          input.prompt,
          input.idempotencyKey,
          input.requestHash,
          JSON.stringify(input.proposedPlaces),
          input.dayFrame,
          input.warnings,
          input.createdAt,
          input.agentUsage === undefined ? null : JSON.stringify(input.agentUsage),
          input.mode === 'manual' ? 'draft' : 'proposed',
          input.mode ?? 'agent',
        ],
      );
    } catch (error) {
      if (input.idempotencyKey !== null && isPlanIdempotencyConflictError(error)) {
        throw new PlanIdempotencyConflictError();
      }
      throw error;
    }
    const row = rows[0];
    if (row === undefined) throw new Error('INSERT INTO plans returned no row');
    return toPlanRecord(row);
  }

  async findById(id: string): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(`SELECT ${PLAN_COLUMNS} FROM plans WHERE id = $1`, [
      id,
    ]);
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }

  async findByIdempotencyKey(
    tripId: string,
    createdBy: string,
    idempotencyKey: string,
  ): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(
      `SELECT ${PLAN_COLUMNS} FROM plans
       WHERE trip_id = $1 AND created_by = $2 AND idempotency_key = $3`,
      [tripId, createdBy, idempotencyKey],
    );
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }

  async listVisibleForUser(tripId: string, userId: string): Promise<PlanRecord[]> {
    const rows = await this.db.query<PlanRow>(
      `SELECT ${PLAN_COLUMNS} FROM plans
       WHERE trip_id = $1 AND (status = 'saved' OR created_by = $2)
       ORDER BY created_at ASC`,
      [tripId, userId],
    );
    return rows.map(toPlanRecord);
  }

  async reserveConfirmation(id: string, now: Date, until: Date): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(
      `UPDATE plans
       SET confirmation_until = $3,
           agent_usage = CASE WHEN confirmation_until IS NULL THEN agent_usage END
       WHERE id = $1 AND status = 'proposed'
         AND (confirmation_until IS NULL OR confirmation_until <= $2)
       RETURNING ${PLAN_COLUMNS}`,
      [id, now, until],
    );
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }

  async releaseConfirmation(id: string, until: Date, agentUsage: AgentUsage): Promise<void> {
    await this.db.query(
      `UPDATE plans SET confirmation_until = NULL, agent_usage = $3::jsonb
       WHERE id = $1 AND confirmation_until = $2`,
      [id, until, JSON.stringify(agentUsage)],
    );
  }

  async confirmPlaces(id: string, update: ConfirmPlacesUpdate): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(
      `UPDATE plans
       SET status = 'draft',
           pinned_place_ids = $2,
           removed_place_ids = $3,
           schedule = $4::jsonb,
           cost = $5::jsonb,
           warnings = $6,
           updated_at = $7,
           confirmation_until = NULL,
           revision = revision + 1
       WHERE id = $1 AND status = 'proposed' AND confirmation_until IS NOT DISTINCT FROM $8
       RETURNING ${PLAN_COLUMNS}`,
      [
        id,
        update.pinnedPlaceIds,
        update.removedPlaceIds,
        JSON.stringify(update.schedule),
        update.cost === null ? null : JSON.stringify(update.cost),
        update.warnings,
        update.updatedAt,
        update.confirmationUntil ?? null,
      ],
    );
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }

  async editDraft(id: string, update: EditDraftUpdate): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(
      `UPDATE plans
       SET schedule = $2::jsonb,
           cost = $3::jsonb,
           updated_at = $4,
           revision = revision + 1
       WHERE id = $1 AND status = 'draft' AND ($5::integer IS NULL OR revision = $5::integer)
       RETURNING ${PLAN_COLUMNS}`,
      [
        id,
        JSON.stringify(update.schedule),
        update.cost === null ? null : JSON.stringify(update.cost),
        update.updatedAt,
        update.expectedRevision ?? null,
      ],
    );
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }

  async editSaved(id: string, update: EditSavedUpdate): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(
      `UPDATE plans
       SET schedule = $2::jsonb,
           cost = $3::jsonb,
           updated_at = $4,
           updated_by = $5,
           revision = revision + 1
       WHERE id = $1 AND status = 'saved' AND revision = $6
       RETURNING ${PLAN_COLUMNS}`,
      [
        id,
        JSON.stringify(update.schedule),
        JSON.stringify(update.cost),
        update.updatedAt,
        update.updatedBy,
        update.expectedRevision,
      ],
    );
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }

  async save(id: string, update: SavePlanUpdate): Promise<PlanRecord | null> {
    const rows = await this.db.query<PlanRow>(
      `UPDATE plans
       SET status = 'saved',
           schedule = $2::jsonb,
           cost = $3::jsonb,
           warnings = '{}',
           updated_at = $4,
           saved_at = $4,
           revision = revision + 1
       WHERE id = $1 AND status = 'draft' AND ($5::jsonb IS NULL OR schedule = $5::jsonb)
       RETURNING ${PLAN_COLUMNS}`,
      [
        id,
        JSON.stringify(update.schedule),
        JSON.stringify(update.cost),
        update.savedAt,
        update.expectedSchedule === undefined ? null : JSON.stringify(update.expectedSchedule),
      ],
    );
    return rows[0] === undefined ? null : toPlanRecord(rows[0]);
  }
}

function toTrip(row: TripRow): Trip {
  return {
    id: row.id,
    groupId: row.group_id,
    title: row.title,
    startDate: row.start_date,
    endDate: row.end_date,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
  };
}

function parseJson<T>(value: T | string): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
}

function toPlanRecord(row: PlanRow): PlanRecord {
  return {
    id: row.id,
    tripId: row.trip_id,
    groupId: row.group_id,
    createdBy: row.created_by,
    status: row.status,
    mode: row.mode,
    revision: row.revision,
    updatedBy: row.updated_by,
    prompt: row.prompt,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    proposedPlaces: parseJson(row.proposed_places),
    dayFrame: row.day_frame,
    pinnedPlaceIds: [...row.pinned_place_ids],
    removedPlaceIds: [...row.removed_place_ids],
    schedule: row.schedule === null ? null : parseJson(row.schedule),
    cost: row.cost === null ? null : parseJson(row.cost),
    warnings: [...row.warnings],
    agentUsage: row.agent_usage === null ? null : parseJson(row.agent_usage),
    confirmationUntil: row.confirmation_until === null ? null : new Date(row.confirmation_until),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    savedAt: row.saved_at === null ? null : new Date(row.saved_at),
  };
}
