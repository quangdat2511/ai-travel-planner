import type { SqlClient } from '../db/db.js';
import { compareCodePoints } from '../places/text.js';

export type UserPlaceKind = 'visited' | 'want_to_go';

export interface UserPlaceEntry {
  placeId: string;
  createdAt: Date;
}

// A user's own places: check-ins (visited) and the want-to-go list.
export interface UserPlaceRepository {
  visitedPlaceIds(userId: string): Promise<ReadonlySet<string>>;
  wantToGoPlaceIds(userId: string): Promise<ReadonlySet<string>>;
  listPlaces(userId: string, kind: UserPlaceKind): Promise<UserPlaceEntry[]>;
  addWantToGoPlace(userId: string, placeId: string, at: Date): Promise<UserPlaceEntry>;
  removeWantToGoPlace(userId: string, placeId: string): Promise<boolean>;
  checkInPlace(userId: string, placeId: string, at: Date): Promise<UserPlaceEntry>;
  hasVisited(userId: string, placeId: string): Promise<boolean>;
}

export class InMemoryUserPlaceRepository implements UserPlaceRepository {
  readonly #visited = new Map<string, Map<string, Date>>();
  readonly #wantToGo = new Map<string, Map<string, Date>>();

  checkIn(userId: string, placeId: string, at: Date = new Date()): void {
    addEntry(this.#visited, userId, placeId, at);
  }

  addWantToGo(userId: string, placeId: string, at: Date = new Date()): void {
    addEntry(this.#wantToGo, userId, placeId, at);
  }

  visitedPlaceIds(userId: string): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set(this.#visited.get(userId)?.keys()));
  }

  wantToGoPlaceIds(userId: string): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set(this.#wantToGo.get(userId)?.keys()));
  }

  listPlaces(userId: string, kind: UserPlaceKind): Promise<UserPlaceEntry[]> {
    const map = kind === 'visited' ? this.#visited.get(userId) : this.#wantToGo.get(userId);
    if (map === undefined) return Promise.resolve([]);
    const entries = [...map.entries()].map(([placeId, createdAt]) => ({ placeId, createdAt }));
    entries.sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || compareCodePoints(a.placeId, b.placeId),
    );
    return Promise.resolve(entries);
  }

  addWantToGoPlace(userId: string, placeId: string, at: Date): Promise<UserPlaceEntry> {
    const createdAt = addEntry(this.#wantToGo, userId, placeId, at);
    return Promise.resolve({ placeId, createdAt });
  }

  removeWantToGoPlace(userId: string, placeId: string): Promise<boolean> {
    const map = this.#wantToGo.get(userId);
    if (map === undefined) return Promise.resolve(false);
    return Promise.resolve(map.delete(placeId));
  }

  checkInPlace(userId: string, placeId: string, at: Date): Promise<UserPlaceEntry> {
    const createdAt = addEntry(this.#visited, userId, placeId, at);
    return Promise.resolve({ placeId, createdAt });
  }

  hasVisited(userId: string, placeId: string): Promise<boolean> {
    return Promise.resolve(this.#visited.get(userId)?.has(placeId) ?? false);
  }
}

function addEntry(
  index: Map<string, Map<string, Date>>,
  userId: string,
  placeId: string,
  at: Date,
): Date {
  const map = index.get(userId) ?? new Map<string, Date>();
  const existing = map.get(placeId);
  if (existing !== undefined) return existing;
  map.set(placeId, at);
  index.set(userId, map);
  return at;
}

export class PostgresUserPlaceRepository implements UserPlaceRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  visitedPlaceIds(userId: string): Promise<ReadonlySet<string>> {
    return this.#placeIds(userId, 'visited');
  }

  wantToGoPlaceIds(userId: string): Promise<ReadonlySet<string>> {
    return this.#placeIds(userId, 'want_to_go');
  }

  async listPlaces(userId: string, kind: UserPlaceKind): Promise<UserPlaceEntry[]> {
    const rows = await this.#db.query<{ place_id: string; created_at: Date }>(
      `SELECT place_id, created_at
       FROM user_places
       WHERE user_id = $1 AND kind = $2
       ORDER BY created_at DESC, place_id ASC`,
      [userId, kind],
    );
    return rows.map((row) => ({
      placeId: row.place_id,
      createdAt: new Date(row.created_at),
    }));
  }

  addWantToGoPlace(userId: string, placeId: string, at: Date): Promise<UserPlaceEntry> {
    return this.#upsertKind(userId, placeId, 'want_to_go', at);
  }

  async removeWantToGoPlace(userId: string, placeId: string): Promise<boolean> {
    const rows = await this.#db.query<{ place_id: string }>(
      `DELETE FROM user_places
       WHERE user_id = $1 AND place_id = $2 AND kind = 'want_to_go'
       RETURNING place_id`,
      [userId, placeId],
    );
    return rows.length > 0;
  }

  checkInPlace(userId: string, placeId: string, at: Date): Promise<UserPlaceEntry> {
    return this.#upsertKind(userId, placeId, 'visited', at);
  }

  async hasVisited(userId: string, placeId: string): Promise<boolean> {
    const rows = await this.#db.query<{ place_id: string }>(
      `SELECT place_id FROM user_places WHERE user_id = $1 AND place_id = $2 AND kind = 'visited'`,
      [userId, placeId],
    );
    return rows.length > 0;
  }

  async #upsertKind(
    userId: string,
    placeId: string,
    kind: UserPlaceKind,
    at: Date,
  ): Promise<UserPlaceEntry> {
    const rows = await this.#db.query<{ place_id: string; created_at: Date }>(
      `WITH inserted AS (
         INSERT INTO user_places (user_id, place_id, kind, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, place_id, kind) DO NOTHING
         RETURNING place_id, created_at
       )
       SELECT place_id, created_at FROM inserted
       UNION ALL
       SELECT place_id, created_at FROM user_places
       WHERE user_id = $1 AND place_id = $2 AND kind = $3
         AND NOT EXISTS (SELECT 1 FROM inserted)`,
      [userId, placeId, kind, at],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error(`user_places upsert returned no row for ${placeId}`);
    }
    return { placeId: row.place_id, createdAt: new Date(row.created_at) };
  }

  async #placeIds(userId: string, kind: UserPlaceKind): Promise<ReadonlySet<string>> {
    const rows = await this.#db.query<{ place_id: string }>(
      'SELECT place_id FROM user_places WHERE user_id = $1 AND kind = $2',
      [userId, kind],
    );
    return new Set(rows.map((row) => row.place_id));
  }
}
