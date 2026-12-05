import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/db.js';
import {
  appliedVersions,
  assertMigrated,
  type Migration,
  MigrationError,
  migrateDown,
  migrateUp,
  readMigrations,
} from '../../src/db/migrate.js';
import { pgliteDb, resetDb, tableNames } from '../support/pglite.js';

const one: Migration = {
  version: '0001',
  name: 'one',
  up: 'CREATE TABLE one (id text PRIMARY KEY);',
  down: 'DROP TABLE one;',
};
const two: Migration = {
  version: '0002',
  name: 'two',
  up: 'CREATE TABLE two (id text PRIMARY KEY);',
  down: 'DROP TABLE two;',
};

const folders: string[] = [];

/** A new folder that holds these files. */
async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atp-migrations-'));
  folders.push(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return dir;
}

afterAll(async () => {
  for (const dir of folders) await rm(dir, { recursive: true, force: true });
});

describe('readMigrations', () => {
  it('reads the migrations of the API, from 0001, each with an up and a down script', async () => {
    const migrations = await readMigrations();
    expect(migrations[0]?.version).toBe('0001');
    const versions = migrations.map((migration) => migration.version);
    expect(versions).toEqual([...versions].sort());
    expect(new Set(versions).size).toBe(versions.length);
    for (const migration of migrations) {
      expect(migration.name).toMatch(/^[a-z0-9_]+$/);
      expect(migration.up.trim()).not.toBe('');
      expect(migration.down.trim()).not.toBe('');
    }
  });

  it('sorts the migrations by version', async () => {
    const dir = await folder({
      '0002_b.up.sql': 'SELECT 2;',
      '0002_b.down.sql': 'SELECT -2;',
      '0001_a.up.sql': 'SELECT 1;',
      '0001_a.down.sql': 'SELECT -1;',
    });
    expect(await readMigrations(dir)).toEqual([
      { version: '0001', name: 'a', up: 'SELECT 1;', down: 'SELECT -1;' },
      { version: '0002', name: 'b', up: 'SELECT 2;', down: 'SELECT -2;' },
    ]);
  });

  it('refuses an up script without its down script', async () => {
    const dir = await folder({ '0001_a.up.sql': 'SELECT 1;' });
    await expect(readMigrations(dir)).rejects.toThrow(MigrationError);
    await expect(readMigrations(dir)).rejects.toThrow(/0001_a\.down\.sql/);
  });

  it('refuses a file with another name', async () => {
    const dir = await folder({
      '0001_a.up.sql': 'SELECT 1;',
      '0001_a.down.sql': 'SELECT -1;',
      'add-users.sql': 'SELECT 2;',
    });
    await expect(readMigrations(dir)).rejects.toThrow(/add-users\.sql/);
  });

  it('refuses two migrations with one version', async () => {
    const dir = await folder({
      '0001_a.up.sql': 'SELECT 1;',
      '0001_a.down.sql': 'SELECT -1;',
      '0001_b.up.sql': 'SELECT 2;',
      '0001_b.down.sql': 'SELECT -2;',
    });
    await expect(readMigrations(dir)).rejects.toThrow(/0001/);
  });
});

describe('migrateUp, migrateDown and assertMigrated', () => {
  let db: Db;

  beforeAll(async () => {
    db = await pgliteDb();
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await resetDb(db);
  });

  it('applies every migration once, in order', async () => {
    expect(await migrateUp(db, [one, two])).toEqual(['0001', '0002']);
    expect(await tableNames(db)).toEqual(['one', 'schema_migrations', 'two']);
    expect(await appliedVersions(db)).toEqual(['0001', '0002']);
    expect(await migrateUp(db, [one, two])).toEqual([]);
  });

  it('applies only the migrations that are new', async () => {
    await migrateUp(db, [one]);
    expect(await migrateUp(db, [one, two])).toEqual(['0002']);
  });

  it('reverts the last migration only, and then the one before it', async () => {
    await migrateUp(db, [one, two]);
    expect(await migrateDown(db, [one, two])).toBe('0002');
    expect(await tableNames(db)).toEqual(['one', 'schema_migrations']);
    expect(await appliedVersions(db)).toEqual(['0001']);
    expect(await migrateDown(db, [one, two])).toBe('0001');
    expect(await migrateDown(db, [one, two])).toBeNull();
    expect(await tableNames(db)).toEqual(['schema_migrations']);
  });

  it('reverts nothing on an empty database', async () => {
    expect(await migrateDown(db, [one])).toBeNull();
    expect(await appliedVersions(db)).toEqual([]);
  });

  it('rolls back a migration that fails, and keeps the migrations before it', async () => {
    const broken: Migration = {
      version: '0002',
      name: 'broken',
      up: 'CREATE TABLE half (id text); SELECT * FROM missing_table;',
      down: 'DROP TABLE half;',
    };
    await expect(migrateUp(db, [one, broken])).rejects.toThrow(/0002_broken/);
    expect(await tableNames(db)).toEqual(['one', 'schema_migrations']);
    expect(await appliedVersions(db)).toEqual(['0001']);
  });

  it('refuses a database that has a migration that this code does not know', async () => {
    await migrateUp(db, [one, two]);
    await expect(migrateUp(db, [one])).rejects.toThrow(/0002/);
    await expect(migrateDown(db, [one])).rejects.toThrow(/0002/);
    await expect(assertMigrated(db, [one])).rejects.toThrow(/0002/);
    expect(await appliedVersions(db)).toEqual(['0001', '0002']);
  });

  it('refuses a new migration that is older than the last one applied', async () => {
    await migrateUp(db, [two]);
    await expect(migrateUp(db, [one, two])).rejects.toThrow(/0001_one/);
    expect(await tableNames(db)).toEqual(['schema_migrations', 'two']);
  });

  it('passes when every migration is applied', async () => {
    await migrateUp(db, [one, two]);
    await expect(assertMigrated(db, [one, two])).resolves.toBeUndefined();
  });

  it('names each migration that is not applied, and the command that applies it', async () => {
    await expect(assertMigrated(db, [one, two])).rejects.toThrow(MigrationError);
    await migrateUp(db, [one]);
    await expect(assertMigrated(db, [one, two])).rejects.toThrow(
      /0002_two.*npm run migrate|npm run migrate.*0002_two/s,
    );
  });
});
