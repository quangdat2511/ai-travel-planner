import { readFile } from 'node:fs/promises';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { inject } from 'vitest';
import type { Db, SqlClient } from '../../src/db/db.js';
import { migrateUp, readMigrations } from '../../src/db/migrate.js';

// PGlite is Postgres compiled to WebAssembly. It runs inside the test process, so the tests of the
// SQL need no database server and no network. Production uses the same SQL through pg.

function clientOf(pg: PGlite | Transaction): SqlClient {
  return {
    async query<Row extends object = Record<string, unknown>>(
      text: string,
      params: readonly unknown[] = [],
    ): Promise<Row[]> {
      const result = await pg.query<Row>(text, [...params]);
      return result.rows;
    },
    async exec(sql: string): Promise<void> {
      await pg.exec(sql);
    },
  };
}

/** An empty database in memory: a copy of the one that pglite-template.ts builds for the run. */
async function emptyDb(): Promise<PGlite> {
  const template = await readFile(inject('pgliteTemplate'));
  return PGlite.create({ loadDataDir: new Blob([template]) });
}

/** A database on PGlite. Without `dataDir` it lives in memory, else in that folder. */
export async function pgliteDb(dataDir?: string): Promise<Db> {
  const pg = dataDir === undefined ? await emptyDb() : await PGlite.create(dataDir);
  return {
    ...clientOf(pg),
    transaction: (fn) => pg.transaction((tx) => fn(clientOf(tx))),
    close: () => pg.close(),
  };
}

/** A database in memory with every migration of apps/api/migrations applied. */
export async function migratedDb(): Promise<Db> {
  const db = await pgliteDb();
  await migrateUp(db, await readMigrations());
  return db;
}

/** Removes every table, the table of applied migrations too. */
export async function resetDb(db: SqlClient): Promise<void> {
  await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
}

/** The tables of the public schema, by name. */
export async function tableNames(db: SqlClient): Promise<string[]> {
  const rows = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' ORDER BY table_name`,
  );
  return rows.map((row) => row.table_name);
}
