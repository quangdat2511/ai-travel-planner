import type { SqlClient } from '../db/db.js';

export interface GroupRepository {
  /** The user ids of the members, or `null` when no group has this id. */
  memberIds(groupId: string): Promise<readonly string[] | null>;
}

export class InMemoryGroupRepository implements GroupRepository {
  readonly #groups: ReadonlyMap<string, readonly string[]>;

  constructor(groups: Record<string, readonly string[]> = {}) {
    this.#groups = new Map(Object.entries(groups));
  }

  memberIds(groupId: string): Promise<readonly string[] | null> {
    return Promise.resolve(this.#groups.get(groupId) ?? null);
  }
}

export class PostgresGroupRepository implements GroupRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  /** The members in code point order of their ids. */
  async memberIds(groupId: string): Promise<readonly string[] | null> {
    const rows = await this.#db.query<{ user_id: string | null }>(
      `SELECT m.user_id
       FROM groups g LEFT JOIN group_members m ON m.group_id = g.id
       WHERE g.id = $1
       ORDER BY m.user_id COLLATE "C"`,
      [groupId],
    );
    if (rows.length === 0) return null;
    return rows.flatMap((row) => (row.user_id === null ? [] : [row.user_id]));
  }
}
