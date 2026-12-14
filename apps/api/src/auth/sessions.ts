import { createHash, randomBytes } from 'node:crypto';
import type { SqlClient } from '../db/db.js';

export const ROLES = ['traveler', 'business', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Session {
  userId: string;
  role: Role;
  expiresAt: Date;
}

/** A session lasts 7 days from the sign-in (docs/contract/auth.md, section 3). */
export const SESSION_LIFETIME_MS = 7 * 24 * 3_600_000;

// The session is the only source of the user id, for every route and every tool of the agent.
export interface SessionStore {
  /** Returns an expired session too. The caller compares `expiresAt` with its own clock. */
  find(token: string): Promise<Session | null>;
  create(token: string, session: Session): Promise<void>;
  /** Deletes the session of the token. A token without a session is not an error. */
  delete(token: string): Promise<void>;
}

/** 32 random bytes in base64url: 43 characters. */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** The SHA-256 of a session token, in hex. The database stores this hash, never the token. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;
const TOKEN_FORMAT = /^[A-Za-z0-9\-._~+/]+=*$/;

export const SESSION_COOKIE_NAME = 'atp_session';
export const SESSION_HINT_COOKIE_NAME = 'atp_logged_in';

export interface Caller {
  token: string;
  session: Session;
}

function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined || cookieHeader === '') return undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

/**
 * Reads `Authorization: Bearer <token>`, or falls back to the `atp_session` cookie when no
 * `Authorization` header is present. Returns null when neither is present, and 'invalid' when
 * the token is not a live session at `now`.
 */
export async function authenticate(
  header: string | undefined,
  sessions: SessionStore,
  now: number,
  cookieHeader?: string,
): Promise<Caller | null | 'invalid'> {
  let token: string | undefined;
  if (header !== undefined) {
    token = BEARER.exec(header)?.[1];
    if (token === undefined) return 'invalid';
  } else {
    const cookieToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    if (cookieToken === undefined || cookieToken === '') return null;
    if (!TOKEN_FORMAT.test(cookieToken)) return 'invalid';
    token = cookieToken;
  }
  const session = await sessions.find(token);
  if (session === null || session.expiresAt.getTime() <= now) return 'invalid';
  return { token, session };
}

export class InMemorySessionStore implements SessionStore {
  readonly #sessions: Map<string, Session>;

  constructor(sessions: Record<string, Session> = {}) {
    this.#sessions = new Map(Object.entries(sessions));
  }

  find(token: string): Promise<Session | null> {
    return Promise.resolve(this.#sessions.get(token) ?? null);
  }

  create(token: string, session: Session): Promise<void> {
    this.#sessions.set(token, session);
    return Promise.resolve();
  }

  delete(token: string): Promise<void> {
    this.#sessions.delete(token);
    return Promise.resolve();
  }
}

export class PostgresSessionStore implements SessionStore {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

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

  /** The role comes from the account when the session is read, so it is not stored here. */
  async create(token: string, session: Session): Promise<void> {
    await this.#db.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [hashToken(token), session.userId, session.expiresAt],
    );
  }

  async delete(token: string): Promise<void> {
    await this.#db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  }
}
