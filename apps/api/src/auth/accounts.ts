import type { SqlClient } from '../db/db.js';
import type { Interest } from '../places/catalog.js';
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

export interface AccountRepository {
  /** Makes an account without interests, unless another account has the email. */
  create(account: NewAccount): Promise<Account | 'email-taken'>;
  findById(id: string): Promise<Account | null>;
  /** The account and its password hash. Only the sign-in reads the hash. */
  findForSignIn(email: string): Promise<{ account: Account; passwordHash: string } | null>;
  setInterests(id: string, interests: readonly Interest[]): Promise<Account | null>;
  /**
   * For the seed script: makes the account, or updates the account with this email. An update
   * keeps the id, the email and the creation time.
   */
  upsertByEmail(account: SeedAccount): Promise<Account>;
}

interface Stored {
  account: Account;
  passwordHash: string;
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

  findForSignIn(email: string): Promise<{ account: Account; passwordHash: string } | null> {
    return Promise.resolve(this.#byEmail(email) ?? null);
  }

  setInterests(id: string, interests: readonly Interest[]): Promise<Account | null> {
    const stored = this.#byId.get(id);
    if (stored === undefined) return Promise.resolve(null);
    stored.account = { ...stored.account, interests: [...interests] };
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

  #put(input: SeedAccount): Account {
    const { passwordHash, ...rest } = input;
    const account: Account = { ...rest, interests: [...input.interests] };
    this.#byId.set(account.id, { account, passwordHash });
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

  async findForSignIn(email: string): Promise<{ account: Account; passwordHash: string } | null> {
    const [row] = await this.#db.query<AccountRow & { password_hash: string }>(
      `SELECT ${COLUMNS}, password_hash FROM users WHERE lower(email) = lower($1)`,
      [email],
    );
    return row === undefined ? null : { account: toAccount(row), passwordHash: row.password_hash };
  }

  async setInterests(id: string, interests: readonly Interest[]): Promise<Account | null> {
    const [row] = await this.#db.query<AccountRow>(
      `UPDATE users SET interests = $2::text[] WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, [...interests]],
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
