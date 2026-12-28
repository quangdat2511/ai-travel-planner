import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    /** The file with the data folder of an empty PGlite database. */
    pgliteTemplate: string;
  }
}

// PGlite.create() runs initdb, the Postgres program that builds a new database. That takes about
// 2 seconds of CPU time, and much more when several workers do it at the same time. The unit tests
// need many empty databases. Build one here, before the workers start, and pgliteDb() loads a copy.
// The template has no migration: each test still applies the real files of apps/api/migrations.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const dir = await mkdtemp(join(tmpdir(), 'atp-pglite-'));
  const remove = () => rm(dir, { recursive: true, force: true });
  try {
    const pg = await PGlite.create();
    const dump = await pg.dumpDataDir('none');
    await pg.close();
    const file = join(dir, 'empty.tar');
    await writeFile(file, Buffer.from(await dump.arrayBuffer()));
    project.provide('pgliteTemplate', file);
  } catch (error) {
    await remove();
    throw error;
  }
  return remove;
}
