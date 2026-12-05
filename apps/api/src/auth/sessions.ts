import { createHash } from 'node:crypto';
import type { SqlClient } from '../db/db.js';

export const ROLES = ['traveler', 'business', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Session {
  userId: string;
  role: Role;
  expiresAt: Date;
}

// Sign-in is not built yet (#10). Until then, the sessions come from the database or the tests.
export interface SessionStore {
  find(token: string): Promise<Session | null>;
}

/** The SHA-256 of a session token, in hex. The database stores this hash, never the token. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class InMemorySessionStore implements SessionStore {
  readonly #sessions: ReadonlyMap<string, Session>;

  constructor(sessions: Record<string, Session> = {}) {
    this.#sessions = new Map(Object.entries(sessions));
  }

  find(token: string): Promise<Session | null> {
    return Promise.resolve(this.#sessions.get(token) ?? null);
  }
}

export class PostgresSessionStore implements SessionStore {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  /** Returns an expired session too. The caller compares `expiresAt` with its own clock. */
  async find(token: string): Promise<Session | null> {
    const [row] = await this.#db.query<{ user_id: string; role: Role; expires_at: Date }>(
      `SELECT s.user_id, u.role, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [hashToken(token)],
    );
    return row === undefined
      ? null
      : { userId: row.user_id, role: row.role, expiresAt: row.expires_at };
  }
}
