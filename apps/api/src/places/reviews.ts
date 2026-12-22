import type { AccountRepository } from '../auth/accounts.js';
import type { SqlClient } from '../db/db.js';
import { compareCodePoints } from './text.js';

export interface PlaceReview {
  id: string;
  placeId: string;
  authorId: string;
  authorDisplayName: string;
  rating: number;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertPlaceReviewInput {
  id: string;
  placeId: string;
  userId: string;
  rating: number;
  comment: string | null;
  now: Date;
}

export interface UpsertPlaceReviewResult {
  review: PlaceReview;
  created: boolean;
}

export interface PlaceReviewRepository {
  listByPlace(placeId: string): Promise<PlaceReview[]>;
  upsert(input: UpsertPlaceReviewInput): Promise<UpsertPlaceReviewResult>;
}

interface StoredReview {
  id: string;
  placeId: string;
  userId: string;
  rating: number;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class InMemoryPlaceReviewRepository implements PlaceReviewRepository {
  readonly #accounts: AccountRepository;
  readonly #byKey = new Map<string, StoredReview>();

  constructor(accounts: AccountRepository) {
    this.#accounts = accounts;
  }

  async listByPlace(placeId: string): Promise<PlaceReview[]> {
    const matching = [...this.#byKey.values()].filter((row) => row.placeId === placeId);
    matching.sort(
      (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || compareCodePoints(a.id, b.id),
    );
    return Promise.all(
      matching.map(async (row) => {
        const account = await this.#accounts.findById(row.userId);
        return {
          id: row.id,
          placeId: row.placeId,
          authorId: row.userId,
          authorDisplayName: account?.displayName ?? 'Thành viên',
          rating: row.rating,
          comment: row.comment,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      }),
    );
  }

  async upsert(input: UpsertPlaceReviewInput): Promise<UpsertPlaceReviewResult> {
    const key = `${input.userId}:${input.placeId}`;
    const existing = this.#byKey.get(key);
    const created = existing === undefined;
    const stored: StoredReview = {
      id: existing?.id ?? input.id,
      placeId: input.placeId,
      userId: input.userId,
      rating: input.rating,
      comment: input.comment,
      createdAt: existing?.createdAt ?? input.now,
      updatedAt: input.now,
    };
    this.#byKey.set(key, stored);
    const account = await this.#accounts.findById(input.userId);
    return {
      created,
      review: {
        id: stored.id,
        placeId: stored.placeId,
        authorId: stored.userId,
        authorDisplayName: account?.displayName ?? 'Thành viên',
        rating: stored.rating,
        comment: stored.comment,
        createdAt: stored.createdAt,
        updatedAt: stored.updatedAt,
      },
    };
  }
}

interface ReviewRow {
  id: string;
  place_id: string;
  user_id: string;
  display_name: string;
  rating: number;
  comment: string | null;
  created_at: Date;
  updated_at: Date;
}

export class PostgresPlaceReviewRepository implements PlaceReviewRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async listByPlace(placeId: string): Promise<PlaceReview[]> {
    const rows = await this.#db.query<ReviewRow>(
      `SELECT r.id, r.place_id, r.user_id, u.display_name, r.rating, r.comment, r.created_at, r.updated_at
       FROM place_reviews r
       JOIN users u ON u.id = r.user_id
       WHERE r.place_id = $1
       ORDER BY r.updated_at DESC, r.id ASC`,
      [placeId],
    );
    return rows.map(toPlaceReview);
  }

  async upsert(input: UpsertPlaceReviewInput): Promise<UpsertPlaceReviewResult> {
    const rows = await this.#db.query<ReviewRow & { inserted: boolean }>(
      `WITH upserted AS (
         INSERT INTO place_reviews (id, place_id, user_id, rating, comment, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT (user_id, place_id) DO UPDATE
           SET rating = EXCLUDED.rating,
               comment = EXCLUDED.comment,
               updated_at = EXCLUDED.updated_at
         RETURNING id, place_id, user_id, rating, comment, created_at, updated_at, (xmax = 0) AS inserted
       )
       SELECT r.id, r.place_id, r.user_id, u.display_name, r.rating, r.comment, r.created_at, r.updated_at, r.inserted
       FROM upserted r
       JOIN users u ON u.id = r.user_id`,
      [input.id, input.placeId, input.userId, input.rating, input.comment, input.now],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error('place_reviews upsert returned no row');
    }
    return {
      created: row.inserted,
      review: toPlaceReview(row),
    };
  }
}

function toPlaceReview(row: ReviewRow): PlaceReview {
  return {
    id: row.id,
    placeId: row.place_id,
    authorId: row.user_id,
    authorDisplayName: row.display_name,
    rating: row.rating,
    comment: row.comment,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}
