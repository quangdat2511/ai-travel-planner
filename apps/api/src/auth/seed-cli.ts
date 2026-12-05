import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadMigrateConfig } from '../config.js';
import { assertMigrated, readMigrations } from '../db/migrate.js';
import { connectPostgres } from '../db/postgres.js';
import { PostgresAccountRepository } from './accounts.js';
import { scryptHasher } from './passwords.js';
import { parseSeedFile, seedAccounts } from './seed.js';

// npm run seed:accounts -- <file>
// Makes or updates the accounts of a seed file in the database of DATABASE_URL. A relative path
// is relative to apps/api. apps/api/seed/accounts.example.json shows the format.

async function main(): Promise<void> {
  const file = process.argv[2];
  if (file === undefined) throw new Error('Give the seed file: npm run seed:accounts -- <file>.');
  let json: unknown;
  try {
    json = JSON.parse(await readFile(resolve(file), 'utf8'));
  } catch {
    // The message of JSON.parse can quote the file, and the file holds passwords.
    throw new Error(`${file} is not a readable JSON file.`);
  }
  const entries = parseSeedFile(json);
  const { DATABASE_URL } = loadMigrateConfig();
  const db = connectPostgres(DATABASE_URL);
  try {
    await assertMigrated(db, await readMigrations());
    const seeded = await seedAccounts(entries, {
      accounts: new PostgresAccountRepository(db),
      passwords: scryptHasher(),
      now: () => new Date(),
      newId: randomUUID,
    });
    for (const account of seeded) console.log(`${account.email} (${account.role}): ${account.id}`);
    console.log(`Seeded ${String(seeded.length)} accounts.`);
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
