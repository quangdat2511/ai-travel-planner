import { loadMigrateConfig } from '../config.js';
import { migrateDown, migrateUp, readMigrations } from './migrate.js';
import { connectPostgres } from './postgres.js';

// npm run migrate       applies every migration that the database does not have.
// npm run migrate:down  reverts the last migration of the database.

const command = process.argv[2];

async function main(): Promise<void> {
  if (command !== 'up' && command !== 'down') {
    throw new Error('Run npm run migrate or npm run migrate:down.');
  }
  const { DATABASE_URL } = loadMigrateConfig();
  const migrations = await readMigrations();
  const db = connectPostgres(DATABASE_URL);
  try {
    if (command === 'up') {
      const applied = await migrateUp(db, migrations);
      console.log(
        applied.length === 0
          ? 'The database has every migration.'
          : `Applied ${applied.join(', ')}.`,
      );
    } else {
      const reverted = await migrateDown(db, migrations);
      console.log(reverted === null ? 'The database has no migration.' : `Reverted ${reverted}.`);
    }
  } finally {
    await db.close();
  }
}

try {
  await main();
} catch (error) {
  // The message names the migration or the variable. It never holds the value of DATABASE_URL.
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
