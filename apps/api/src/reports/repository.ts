import type { SqlClient } from '../db/db.js';

/** docs/contract/reports.md, section 2. */
export const REPORT_REASONS = ['closed', 'wrong_price', 'too_far', 'not_a_fit'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export interface ReportRecord {
  id: string;
  planId: string;
  tripId: string;
  groupId: string;
  reporterId: string;
  dayIndex: number;
  stopIndex: number;
  date: string;
  placeId: string;
  arrive: string;
  leave: string;
  reason: ReportReason;
  note: string | null;
  runId: string | null;
  planRevision: number;
  createdAt: Date;
}

export interface ReportRepository {
  create(report: ReportRecord): Promise<ReportRecord>;
  /** The reports of one plan, oldest first. */
  listForPlan(planId: string): Promise<ReportRecord[]>;
  /** The reports of all plans, newest first. */
  listRecent(limit: number): Promise<ReportRecord[]>;
}

function copy(report: ReportRecord): ReportRecord {
  return { ...report, createdAt: new Date(report.createdAt) };
}

export class InMemoryReportRepository implements ReportRepository {
  readonly #reports: ReportRecord[] = [];

  create(report: ReportRecord): Promise<ReportRecord> {
    this.#reports.push(copy(report));
    return Promise.resolve(copy(report));
  }

  listForPlan(planId: string): Promise<ReportRecord[]> {
    return Promise.resolve(
      this.#reports
        .filter((report) => report.planId === planId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(copy),
    );
  }

  listRecent(limit: number): Promise<ReportRecord[]> {
    return Promise.resolve(
      [...this.#reports]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(copy),
    );
  }
}

interface ReportRow {
  id: string;
  plan_id: string;
  trip_id: string;
  group_id: string;
  reporter_id: string;
  day_index: number;
  stop_index: number;
  date: string;
  place_id: string;
  arrive: string;
  leave: string;
  reason: ReportReason;
  note: string | null;
  run_id: string | null;
  plan_revision: number;
  created_at: Date;
}

const COLUMNS = `id, plan_id, trip_id, group_id, reporter_id, day_index, stop_index, date, place_id,
  arrive, leave, reason, note, run_id, plan_revision, created_at`;

function toRecord(row: ReportRow): ReportRecord {
  return {
    id: row.id,
    planId: row.plan_id,
    tripId: row.trip_id,
    groupId: row.group_id,
    reporterId: row.reporter_id,
    dayIndex: row.day_index,
    stopIndex: row.stop_index,
    date: row.date,
    placeId: row.place_id,
    arrive: row.arrive,
    leave: row.leave,
    reason: row.reason,
    note: row.note,
    runId: row.run_id,
    planRevision: row.plan_revision,
    createdAt: new Date(row.created_at),
  };
}

export class PostgresReportRepository implements ReportRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async create(report: ReportRecord): Promise<ReportRecord> {
    const rows = await this.#db.query<ReportRow>(
      `INSERT INTO plan_reports (${COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING ${COLUMNS}`,
      [
        report.id,
        report.planId,
        report.tripId,
        report.groupId,
        report.reporterId,
        report.dayIndex,
        report.stopIndex,
        report.date,
        report.placeId,
        report.arrive,
        report.leave,
        report.reason,
        report.note,
        report.runId,
        report.planRevision,
        report.createdAt,
      ],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('INSERT INTO plan_reports returned no row');
    return toRecord(row);
  }

  async listForPlan(planId: string): Promise<ReportRecord[]> {
    const rows = await this.#db.query<ReportRow>(
      `SELECT ${COLUMNS} FROM plan_reports WHERE plan_id = $1 ORDER BY created_at, id`,
      [planId],
    );
    return rows.map(toRecord);
  }

  async listRecent(limit: number): Promise<ReportRecord[]> {
    const rows = await this.#db.query<ReportRow>(
      `SELECT ${COLUMNS} FROM plan_reports ORDER BY created_at DESC, id DESC LIMIT $1`,
      [limit],
    );
    return rows.map(toRecord);
  }
}
