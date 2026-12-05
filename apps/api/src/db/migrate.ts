import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, SqlClient } from './db.js';

// Migrations are SQL files in apps/api/migrations: NNNN_name.up.sql and NNNN_name.down.sql.
// The table schema_migrations records the versions that the database has.

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

export interface Migration {
  /** Four digits. The order of the versions is the order of the migrations. */
  version: string;
  name: string;
  up: string;
  down: string;
}

export class MigrationError extends Error {
  override name = 'MigrationError';
}

const FILE = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version    text PRIMARY KEY,
  name       text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

/** Reads every migration of `dir`, in version order. Each has an up and a down script. */
export async function readMigrations(dir: string = MIGRATIONS_DIR): Promise<Migration[]> {
  const scripts = new Map<string, { name: string; up: string | null; down: string | null }>();
  for (const file of (await readdir(dir)).sort()) {
    const match = FILE.exec(file);
    if (match === null) {
      throw new MigrationError(
        `${file}: a migration file is named NNNN_name.up.sql or NNNN_name.down.sql.`,
      );
    }
    const [, version = '', name = '', direction = ''] = match;
    const entry = scripts.get(version) ?? { name, up: null, down: null };
    if (entry.name !== name) {
      throw new MigrationError(
        `Migrations ${version}_${entry.name} and ${version}_${name} have the same version ${version}. Give each migration its own number.`,
      );
    }
    const text = await readFile(join(dir, file), 'utf8');
    if (direction === 'up') entry.up = text;
    else entry.down = text;
    scripts.set(version, entry);
  }

  const migrations: Migration[] = [];
  for (const [version, { name, up, down }] of scripts) {
    if (up === null || down === null) {
      const missing = `${version}_${name}.${up === null ? 'up' : 'down'}.sql`;
      throw new MigrationError(
        `${missing} is missing. Each migration has an up and a down script.`,
      );
    }
    migrations.push({ version, name, up, down });
  }
  return migrations.sort((a, b) => (a.version < b.version ? -1 : 1));
}

/** The versions that the database has, in order. An empty database has none. */
export async function appliedVersions(db: SqlClient): Promise<string[]> {
  const [table] = await db.query<{ name: string | null }>(
    "SELECT to_regclass('schema_migrations')::text AS name",
  );
  if (table?.name == null) return [];
  const rows = await db.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version',
  );
  return rows.map((row) => row.version);
}

/** Applies every migration that the database does not have, each in its own transaction. */
export async function migrateUp(db: Db, migrations: readonly Migration[]): Promise<string[]> {
  await db.exec(CREATE_TABLE);
  const { applied, pending } = await compare(db, migrations);
  const last = applied.at(-1);
  const older = last === undefined ? [] : pending.filter((migration) => migration.version < last);
  if (last !== undefined && older.length > 0) {
    throw new MigrationError(
      `Migration ${older.map(label).join(', ')} is older than ${last}, the last migration of the database. Give it a number after ${last}.`,
    );
  }
  for (const migration of pending) {
    await inTransaction(db, migration, 'up', (tx) =>
      tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
        migration.version,
        migration.name,
      ]),
    );
  }
  return pending.map((migration) => migration.version);
}

/** Reverts the last migration of the database, and returns its version. */
export async function migrateDown(
  db: Db,
  migrations: readonly Migration[],
): Promise<string | null> {
  const { applied } = await compare(db, migrations);
  const last = applied.at(-1);
  const migration = migrations.find((item) => item.version === last);
  if (migration === undefined) return null;
  await inTransaction(db, migration, 'down', (tx) =>
    tx.query('DELETE FROM schema_migrations WHERE version = $1', [migration.version]),
  );
  return migration.version;
}

/** Throws unless the database has every migration, and only those. */
export async function assertMigrated(
  db: SqlClient,
  migrations: readonly Migration[],
): Promise<void> {
  const { pending } = await compare(db, migrations);
  if (pending.length > 0) {
    throw new MigrationError(
      `The database does not have ${pending.length === 1 ? 'migration' : 'migrations'} ${pending.map(label).join(', ')}. Run npm run migrate, then start the server again.`,
    );
  }
}

async function compare(
  db: SqlClient,
  migrations: readonly Migration[],
): Promise<{ applied: string[]; pending: Migration[] }> {
  const applied = await appliedVersions(db);
  const known = new Set(migrations.map((migration) => migration.version));
  const unknown = applied.filter((version) => !known.has(version));
  if (unknown.length > 0) {
    throw new MigrationError(
      `The database has migration ${unknown.join(', ')}, which this code does not have. Deploy the code that has it.`,
    );
  }
  const done = new Set(applied);
  return { applied, pending: migrations.filter((migration) => !done.has(migration.version)) };
}

async function inTransaction(
  db: Db,
  migration: Migration,
  direction: 'up' | 'down',
  record: (tx: SqlClient) => Promise<unknown>,
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await tx.exec(migration[direction]);
      await record(tx);
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new MigrationError(
      `Migration ${label(migration)} (${direction}) failed, and nothing of it stays: ${reason}`,
      { cause: error },
    );
  }
}

function label(migration: Migration): string {
  return `${migration.version}_${migration.name}`;
}
