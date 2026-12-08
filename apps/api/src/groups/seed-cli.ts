import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PostgresAccountRepository } from '../auth/accounts.js';
import { loadMigrateConfig } from '../config.js';
import { assertMigrated, readMigrations } from '../db/migrate.js';
import { connectPostgres } from '../db/postgres.js';
import { PostgresGroupRepository } from './repository.js';
import { parseGroupSeedFile, seedGroups } from './seed.js';

// npm run seed:groups -- <file>
// Makes or updates the groups of a seed file in the database of DATABASE_URL. Run
// npm run seed:accounts first: every member needs an account. A relative path is relative to
// apps/api. apps/api/seed/groups.example.json shows the format.

async function main(): Promise<void> {
  const file = process.argv[2];
  if (file === undefined) throw new Error('Give the seed file: npm run seed:groups -- <file>.');
  let json: unknown;
  try {
    json = JSON.parse(await readFile(resolve(file), 'utf8'));
  } catch {
    throw new Error(`${file} is not a readable JSON file.`);
  }
  const entries = parseGroupSeedFile(json);
  const { DATABASE_URL } = loadMigrateConfig();
  const db = connectPostgres(DATABASE_URL);
  try {
    await assertMigrated(db, await readMigrations());
    const seeded = await seedGroups(entries, {
      accounts: new PostgresAccountRepository(db),
      groups: new PostgresGroupRepository(db),
      now: () => new Date(),
      newId: randomUUID,
    });
    for (const group of seeded) {
      console.log(`${group.name}: ${group.id}, ${String(group.members)} members`);
    }
    console.log(`Seeded ${String(seeded.length)} group${seeded.length === 1 ? '' : 's'}.`);
  } finally {
    await db.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
