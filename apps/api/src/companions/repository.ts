import type { AccountRepository } from '../auth/accounts.js';
import type { SqlClient } from '../db/db.js';
import type { Interest } from '../places/catalog.js';

/** docs/contract/companions.md, section 6. */
export const COMPANION_REPORT_REASONS = [
  'spam',
  'harassment',
  'inappropriate',
  'fake_profile',
  'other',
] as const;
export type CompanionReportReason = (typeof COMPANION_REPORT_REASONS)[number];

export interface CompanionCandidate {
  userId: string;
  displayName: string;
  interests: readonly Interest[];
}

export interface CompanionBlockRecord {
  userId: string;
  displayName: string;
  createdAt: Date;
}

export interface CompanionReportRecord {
  id: string;
  reporterId: string;
  reportedId: string;
  reason: CompanionReportReason;
  note: string | null;
  createdAt: Date;
}

export interface CompanionRepository {
  getOptIn(userId: string): Promise<boolean>;
  setOptIn(userId: string, optedIn: boolean, now: Date): Promise<boolean>;
  /** Opted-in users visible to `viewerId` (excludes self and mutual blocks). */
  listOptedInFor(viewerId: string): Promise<CompanionCandidate[]>;
  block(blockerId: string, blockedId: string, now: Date): Promise<void>;
  unblock(blockerId: string, blockedId: string): Promise<void>;
  listBlocks(blockerId: string): Promise<CompanionBlockRecord[]>;
  createReport(report: CompanionReportRecord): Promise<CompanionReportRecord>;
  listRecentReports(limit: number): Promise<CompanionReportRecord[]>;
}

function copyReport(report: CompanionReportRecord): CompanionReportRecord {
  return { ...report, createdAt: new Date(report.createdAt) };
}

export class InMemoryCompanionRepository implements CompanionRepository {
  readonly #accounts: Pick<AccountRepository, 'findById'>;
  readonly #optIns = new Map<string, boolean>();
  readonly #blocks = new Map<string, Map<string, Date>>();
  readonly #reports: CompanionReportRecord[] = [];

  constructor(accounts: Pick<AccountRepository, 'findById'>) {
    this.#accounts = accounts;
  }

  getOptIn(userId: string): Promise<boolean> {
    return Promise.resolve(this.#optIns.get(userId) ?? false);
  }

  setOptIn(userId: string, optedIn: boolean, _now: Date): Promise<boolean> {
    this.#optIns.set(userId, optedIn);
    return Promise.resolve(optedIn);
  }

  async listOptedInFor(viewerId: string): Promise<CompanionCandidate[]> {
    const viewerBlocks = this.#blocks.get(viewerId);
    const results: CompanionCandidate[] = [];
    for (const [userId, optedIn] of this.#optIns) {
      if (!optedIn || userId === viewerId) continue;
      if (viewerBlocks?.has(userId) === true) continue;
      if (this.#blocks.get(userId)?.has(viewerId) === true) continue;
      const account = await this.#accounts.findById(userId);
      if (account === null) continue;
      results.push({
        userId: account.id,
        displayName: account.displayName,
        interests: [...account.interests],
      });
    }
    return results;
  }

  block(blockerId: string, blockedId: string, now: Date): Promise<void> {
    if (blockerId === blockedId) return Promise.resolve();
    let set = this.#blocks.get(blockerId);
    if (set === undefined) {
      set = new Map<string, Date>();
      this.#blocks.set(blockerId, set);
    }
    if (!set.has(blockedId)) {
      set.set(blockedId, new Date(now));
    }
    return Promise.resolve();
  }

  unblock(blockerId: string, blockedId: string): Promise<void> {
    this.#blocks.get(blockerId)?.delete(blockedId);
    return Promise.resolve();
  }

  async listBlocks(blockerId: string): Promise<CompanionBlockRecord[]> {
    const entries = [...(this.#blocks.get(blockerId)?.entries() ?? [])].sort(
      (a, b) => b[1].getTime() - a[1].getTime(),
    );
    const records: CompanionBlockRecord[] = [];
    for (const [userId, createdAt] of entries) {
      const account = await this.#accounts.findById(userId);
      if (account === null) continue;
      records.push({
        userId,
        displayName: account.displayName,
        createdAt: new Date(createdAt),
      });
    }
    return records;
  }

  createReport(report: CompanionReportRecord): Promise<CompanionReportRecord> {
    this.#reports.push(copyReport(report));
    return Promise.resolve(copyReport(report));
  }

  listRecentReports(limit: number): Promise<CompanionReportRecord[]> {
    return Promise.resolve(
      [...this.#reports]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(copyReport),
    );
  }
}

interface CandidateRow {
  id: string;
  display_name: string;
  interests: Interest[];
}

interface BlockRow {
  blocked_id: string;
  display_name: string;
  created_at: Date;
}

interface ReportRow {
  id: string;
  reporter_id: string;
  reported_id: string;
  reason: CompanionReportReason;
  note: string | null;
  created_at: Date;
}

function toReportRecord(row: ReportRow): CompanionReportRecord {
  return {
    id: row.id,
    reporterId: row.reporter_id,
    reportedId: row.reported_id,
    reason: row.reason,
    note: row.note,
    createdAt: row.created_at,
  };
}

export class PostgresCompanionRepository implements CompanionRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async getOptIn(userId: string): Promise<boolean> {
    const [row] = await this.#db.query<{ opted_in: boolean }>(
      'SELECT opted_in FROM companion_profiles WHERE user_id = $1',
      [userId],
    );
    return row?.opted_in ?? false;
  }

  async setOptIn(userId: string, optedIn: boolean, now: Date): Promise<boolean> {
    const [row] = await this.#db.query<{ opted_in: boolean }>(
      `INSERT INTO companion_profiles (user_id, opted_in, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET opted_in = EXCLUDED.opted_in, updated_at = EXCLUDED.updated_at
       RETURNING opted_in`,
      [userId, optedIn, now],
    );
    return row?.opted_in ?? optedIn;
  }

  async listOptedInFor(viewerId: string): Promise<CompanionCandidate[]> {
    const rows = await this.#db.query<CandidateRow>(
      `SELECT u.id, u.display_name, u.interests
       FROM companion_profiles cp
       JOIN users u ON u.id = cp.user_id
       WHERE cp.opted_in = true
         AND u.id <> $1
         AND NOT EXISTS (
           SELECT 1 FROM companion_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = $1)
         )`,
      [viewerId],
    );
    return rows.map((row) => ({
      userId: row.id,
      displayName: row.display_name,
      interests: row.interests,
    }));
  }

  async block(blockerId: string, blockedId: string, now: Date): Promise<void> {
    if (blockerId === blockedId) return;
    await this.#db.query(
      `INSERT INTO companion_blocks (blocker_id, blocked_id, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
      [blockerId, blockedId, now],
    );
  }

  async unblock(blockerId: string, blockedId: string): Promise<void> {
    await this.#db.query('DELETE FROM companion_blocks WHERE blocker_id = $1 AND blocked_id = $2', [
      blockerId,
      blockedId,
    ]);
  }

  async listBlocks(blockerId: string): Promise<CompanionBlockRecord[]> {
    const rows = await this.#db.query<BlockRow>(
      `SELECT b.blocked_id, u.display_name, b.created_at
       FROM companion_blocks b
       JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC`,
      [blockerId],
    );
    return rows.map((row) => ({
      userId: row.blocked_id,
      displayName: row.display_name,
      createdAt: row.created_at,
    }));
  }

  async createReport(report: CompanionReportRecord): Promise<CompanionReportRecord> {
    const [row] = await this.#db.query<ReportRow>(
      `INSERT INTO companion_reports (id, reporter_id, reported_id, reason, note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, reporter_id, reported_id, reason, note, created_at`,
      [
        report.id,
        report.reporterId,
        report.reportedId,
        report.reason,
        report.note,
        report.createdAt,
      ],
    );
    if (row === undefined) throw new Error('Companion report insert returned no row.');
    return toReportRecord(row);
  }

  async listRecentReports(limit: number): Promise<CompanionReportRecord[]> {
    const rows = await this.#db.query<ReportRow>(
      `SELECT id, reporter_id, reported_id, reason, note, created_at
       FROM companion_reports
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit],
    );
    return rows.map(toReportRecord);
  }
}
