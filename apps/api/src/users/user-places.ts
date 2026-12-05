import type { SqlClient } from '../db/db.js';

// A user's own places: check-ins (visited) and the want-to-go list.
export interface UserPlaceRepository {
  visitedPlaceIds(userId: string): Promise<ReadonlySet<string>>;
  wantToGoPlaceIds(userId: string): Promise<ReadonlySet<string>>;
}

export class InMemoryUserPlaceRepository implements UserPlaceRepository {
  readonly #visited = new Map<string, Set<string>>();
  readonly #wantToGo = new Map<string, Set<string>>();

  checkIn(userId: string, placeId: string): void {
    addTo(this.#visited, userId, placeId);
  }

  addWantToGo(userId: string, placeId: string): void {
    addTo(this.#wantToGo, userId, placeId);
  }

  visitedPlaceIds(userId: string): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set(this.#visited.get(userId)));
  }

  wantToGoPlaceIds(userId: string): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set(this.#wantToGo.get(userId)));
  }
}

function addTo(index: Map<string, Set<string>>, userId: string, placeId: string): void {
  const set = index.get(userId) ?? new Set<string>();
  set.add(placeId);
  index.set(userId, set);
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

  async #placeIds(userId: string, kind: 'visited' | 'want_to_go'): Promise<ReadonlySet<string>> {
    const rows = await this.#db.query<{ place_id: string }>(
      'SELECT place_id FROM user_places WHERE user_id = $1 AND kind = $2',
      [userId, kind],
    );
    return new Set(rows.map((row) => row.place_id));
  }
}
