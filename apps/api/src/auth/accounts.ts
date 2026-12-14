import type { SqlClient } from '../db/db.js';
import type { Interest } from '../places/catalog.js';
import { RESET_COOLDOWN_MS, RESET_LIFETIME_MS } from './passwords.js';
import type { Role } from './sessions.js';

// Accounts (docs/contract/auth.md, section 3). The name and the email are account data: they
// never go to a model. src/users/profile.ts gives the part that the agent may send.

export interface Account {
  id: string;
  /** Lowercase. One account per email. */
  email: string;
  displayName: string;
  role: Role;
  interests: readonly Interest[];
  createdAt: Date;
}

export interface NewAccount {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: Role;
  createdAt: Date;
}

export interface SeedAccount extends NewAccount {
  interests: readonly Interest[];
}

interface SignInAccount {
  account: Account;
  passwordHash: string;
  passwordVersion: number;
}

export interface AccountRepository {
  /** Makes an account without interests, unless another account has the email. */
  create(account: NewAccount): Promise<Account | 'email-taken'>;
  findById(id: string): Promise<Account | null>;
  /** The account and its password hash. Only the sign-in reads the hash. */
  findForSignIn(email: string): Promise<SignInAccount | null>;
  findPasswordHash(id: string): Promise<string | null>;
  issuePasswordReset(email: string, tokenHash: string, now: Date): Promise<string | null>;
  hasPasswordReset(tokenHash: string, now: Date): Promise<boolean>;
  resetPassword(tokenHash: string, newHash: string, now: Date): Promise<boolean>;
  changePassword(id: string, currentHash: string, newHash: string): Promise<boolean>;
  setInterests(id: string, interests: readonly Interest[]): Promise<Account | null>;
  setDisplayName(id: string, displayName: string): Promise<Account | null>;
  /**
   * For the seed script: makes the account, or updates the account with this email. An update
   * keeps the id, the email and the creation time.
   */
  upsertByEmail(account: SeedAccount): Promise<Account>;
}

interface Stored extends SignInAccount {
  reset: { hash: string; expiresAt: number } | null;
  resetRequestedAt: number;
}

export class InMemoryAccountRepository implements AccountRepository {
  readonly #byId = new Map<string, Stored>();

  create(input: NewAccount): Promise<Account | 'email-taken'> {
    if (this.#byEmail(input.email) !== undefined) return Promise.resolve('email-taken');
    return Promise.resolve(this.#put({ ...input, interests: [] }));
  }

  findById(id: string): Promise<Account | null> {
    return Promise.resolve(this.#byId.get(id)?.account ?? null);
  }

  findForSignIn(email: string): Promise<SignInAccount | null> {
    const stored = this.#byEmail(email);
    if (stored === undefined) return Promise.resolve(null);
    const { account, passwordHash, passwordVersion } = stored;
    return Promise.resolve({ account, passwordHash, passwordVersion });
  }

  passwordVersion(id: string): number {
    return this.#byId.get(id)?.passwordVersion ?? 0;
  }

  findPasswordHash(id: string): Promise<string | null> {
    return Promise.resolve(this.#byId.get(id)?.passwordHash ?? null);
  }

  issuePasswordReset(email: string, tokenHash: string, now: Date): Promise<string | null> {
    const stored = this.#byEmail(email);
    const time = now.getTime();
    if (stored === undefined || time < stored.resetRequestedAt + RESET_COOLDOWN_MS) {
      return Promise.resolve(null);
    }
    stored.resetRequestedAt = time;
    stored.reset = { hash: tokenHash, expiresAt: time + RESET_LIFETIME_MS };
    return Promise.resolve(stored.account.email);
  }

  hasPasswordReset(tokenHash: string, now: Date): Promise<boolean> {
    return Promise.resolve(this.#findReset(tokenHash, now) !== undefined);
  }

  resetPassword(tokenHash: string, newHash: string, now: Date): Promise<boolean> {
    const stored = this.#findReset(tokenHash, now);
    if (stored === undefined) return Promise.resolve(false);
    this.#replacePassword(stored, newHash);
    return Promise.resolve(true);
  }

  changePassword(id: string, currentHash: string, newHash: string): Promise<boolean> {
    const stored = this.#byId.get(id);
    if (stored?.passwordHash !== currentHash) return Promise.resolve(false);
    this.#replacePassword(stored, newHash);
    return Promise.resolve(true);
  }

  setInterests(id: string, interests: readonly Interest[]): Promise<Account | null> {
    const stored = this.#byId.get(id);
    if (stored === undefined) return Promise.resolve(null);
    stored.account = { ...stored.account, interests: [...interests] };
    return Promise.resolve(stored.account);
  }

  setDisplayName(id: string, displayName: string): Promise<Account | null> {
    const stored = this.#byId.get(id);
    if (stored === undefined) return Promise.resolve(null);
    stored.account = { ...stored.account, displayName };
    return Promise.resolve(stored.account);
  }

  upsertByEmail(input: SeedAccount): Promise<Account> {
    const existing = this.#byEmail(input.email)?.account;
    const merged =
      existing === undefined
        ? input
        : { ...input, id: existing.id, email: existing.email, createdAt: existing.createdAt };
    return Promise.resolve(this.#put(merged));
  }

  #byEmail(email: string): Stored | undefined {
    const wanted = email.toLowerCase();
    return [...this.#byId.values()].find((stored) => stored.account.email.toLowerCase() === wanted);
  }

  #findReset(tokenHash: string, now: Date): Stored | undefined {
    const time = now.getTime();
    return [...this.#byId.values()].find(
      ({ reset }) => reset?.hash === tokenHash && reset.expiresAt > time,
    );
  }

  #replacePassword(stored: Stored, hash: string): void {
    stored.passwordHash = hash;
    stored.passwordVersion += 1;
    stored.reset = null;
  }

  #put(input: SeedAccount): Account {
    const { passwordHash, ...rest } = input;
    const account: Account = { ...rest, interests: [...input.interests] };
    const existing = this.#byId.get(account.id);
    this.#byId.set(account.id, {
      account,
      passwordHash,
      passwordVersion: existing?.passwordVersion ?? 0,
      resetRequestedAt: existing?.resetRequestedAt ?? -Infinity,
      reset: null,
    });
    return account;
  }
}

interface AccountRow {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  interests: Interest[];
  created_at: Date;
}

const COLUMNS = 'id, email, display_name, role, interests, created_at';
const REPLACE_PASSWORD = `password_hash = $1, password_version = password_version + 1,
  password_reset_hash = NULL, password_reset_expires_at = NULL`;

function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    interests: row.interests,
    createdAt: row.created_at,
  };
}

export class PostgresAccountRepository implements AccountRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  async create(input: NewAccount): Promise<Account | 'email-taken'> {
    // users_email_key makes the email unique, whatever the letter case.
    const [row] = await this.#db.query<AccountRow>(
      `INSERT INTO users (id, email, display_name, password_hash, role, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING ${COLUMNS}`,
      [input.id, input.email, input.displayName, input.passwordHash, input.role, input.createdAt],
    );
    return row === undefined ? 'email-taken' : toAccount(row);
  }

  async findById(id: string): Promise<Account | null> {
    const [row] = await this.#db.query<AccountRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [
      id,
    ]);
    return row === undefined ? null : toAccount(row);
  }

  async findForSignIn(email: string): Promise<SignInAccount | null> {
    const [row] = await this.#db.query<
      AccountRow & { password_hash: string; password_version: number }
    >(
      `SELECT ${COLUMNS}, password_hash, password_version FROM users WHERE lower(email) = lower($1)`,
      [email],
    );
    return row === undefined
      ? null
      : {
          account: toAccount(row),
          passwordHash: row.password_hash,
          passwordVersion: row.password_version,
        };
  }

  async findPasswordHash(id: string): Promise<string | null> {
    const [row] = await this.#db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [id],
    );
    return row?.password_hash ?? null;
  }

  async issuePasswordReset(email: string, tokenHash: string, now: Date): Promise<string | null> {
    const [row] = await this.#db.query<{ email: string }>(
      `UPDATE users
       SET password_reset_hash = $2, password_reset_expires_at = $3, password_reset_requested_at = $4
       WHERE lower(email) = lower($1)
         AND (password_reset_requested_at IS NULL OR password_reset_requested_at <= $5)
       RETURNING email`,
      [
        email,
        tokenHash,
        new Date(now.getTime() + RESET_LIFETIME_MS),
        now,
        new Date(now.getTime() - RESET_COOLDOWN_MS),
      ],
    );
    return row?.email ?? null;
  }

  async hasPasswordReset(tokenHash: string, now: Date): Promise<boolean> {
    const [row] = await this.#db.query(
      'SELECT 1 FROM users WHERE password_reset_hash = $1 AND password_reset_expires_at > $2',
      [tokenHash, now],
    );
    return row !== undefined;
  }

  async resetPassword(tokenHash: string, newHash: string, now: Date): Promise<boolean> {
    const [row] = await this.#db.query(
      `UPDATE users SET ${REPLACE_PASSWORD}
       WHERE password_reset_hash = $2 AND password_reset_expires_at > $3 RETURNING id`,
      [newHash, tokenHash, now],
    );
    return row !== undefined;
  }

  async changePassword(id: string, currentHash: string, newHash: string): Promise<boolean> {
    const [row] = await this.#db.query(
      `UPDATE users SET ${REPLACE_PASSWORD} WHERE id = $2 AND password_hash = $3 RETURNING id`,
      [newHash, id, currentHash],
    );
    return row !== undefined;
  }

  async setInterests(id: string, interests: readonly Interest[]): Promise<Account | null> {
    const [row] = await this.#db.query<AccountRow>(
      `UPDATE users SET interests = $2::text[] WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, [...interests]],
    );
    return row === undefined ? null : toAccount(row);
  }

  async setDisplayName(id: string, displayName: string): Promise<Account | null> {
    const [row] = await this.#db.query<AccountRow>(
      `UPDATE users SET display_name = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, displayName],
    );
    return row === undefined ? null : toAccount(row);
  }

  async upsertByEmail(input: SeedAccount): Promise<Account> {
    const [row] = await this.#db.query<AccountRow>(
      `INSERT INTO users (id, email, display_name, password_hash, role, interests, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::text[], $7)
       ON CONFLICT ((lower(email))) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         password_hash = EXCLUDED.password_hash,
         password_reset_hash = NULL,
         password_reset_expires_at = NULL,
         role = EXCLUDED.role,
         interests = EXCLUDED.interests
       RETURNING ${COLUMNS}`,
      [
        input.id,
        input.email,
        input.displayName,
        input.passwordHash,
        input.role,
        [...input.interests],
        input.createdAt,
      ],
    );
    if (row === undefined) throw new Error(`The seed of ${input.email} returned no row.`);
    return toAccount(row);
  }
}
