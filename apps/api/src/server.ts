import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { InMemoryAccountRepository, PostgresAccountRepository } from './auth/accounts.js';
import {
  createGmailPasswordResetMailer,
  createPasswordResetMailer,
  type PasswordResetMailer,
} from './auth/password-reset-email.js';
import { scryptHasher } from './auth/passwords.js';
import { InMemorySessionStore, PostgresSessionStore } from './auth/sessions.js';
import { loadConfig } from './config.js';
import { loadDataset } from './data/dataset.js';
import { assertMigrated, readMigrations } from './db/migrate.js';
import { connectPostgres } from './db/postgres.js';
import { InMemoryGroupRepository, PostgresGroupRepository } from './groups/repository.js';
import { InMemoryPlaceRepository } from './places/repository.js';
import { catalogOf } from './plans/catalog.js';
import { createForecastLoader } from './plans/forecast.js';
import { createModelClient } from './plans/model-client.js';
import { RetryingModelClient } from './plans/model-retry.js';
import {
  InMemoryPlanRepository,
  InMemoryTripRepository,
  PostgresPlanRepository,
  PostgresTripRepository,
} from './plans/repository.js';
import { InMemoryUserPlaceRepository, PostgresUserPlaceRepository } from './users/user-places.js';

const config = loadConfig();
const webDistDir = fileURLToPath(new URL('../../web/dist', import.meta.url));

// DATA_DIR is relative to apps/api. The server stops here if the dataset breaks a rule.
const apiDir = fileURLToPath(new URL('..', import.meta.url));
const dataset = await loadDataset(resolve(apiDir, config.DATA_DIR));

// With DATABASE_URL, the data is in Postgres, and the server stops here if a migration is missing.
// Without it, the data is in memory, and a restart loses it (docs/decisions/0001-database.md).
const db = config.DATABASE_URL === undefined ? null : connectPostgres(config.DATABASE_URL);
if (db !== null) await assertMigrated(db, await readMigrations());

// The web agent calls the model again after HTTP 429 and 5xx (docs/contract/plans.md, section 3).
// The eval CLI has its own retries, so it uses createModelClient without this wrapper.
const model = createModelClient(config);
const modelClient = model === null ? null : new RetryingModelClient(model);
const {
  PASSWORD_RESET_PUBLIC_ORIGIN,
  RESEND_API_KEY,
  PASSWORD_RESET_FROM,
  GMAIL_USER,
  GMAIL_APP_PASSWORD,
} = config;
let passwordResetMailer: PasswordResetMailer | undefined;
if (PASSWORD_RESET_PUBLIC_ORIGIN !== undefined) {
  if (GMAIL_USER !== undefined && GMAIL_APP_PASSWORD !== undefined) {
    passwordResetMailer = createGmailPasswordResetMailer({
      publicOrigin: PASSWORD_RESET_PUBLIC_ORIGIN,
      user: GMAIL_USER,
      appPassword: GMAIL_APP_PASSWORD,
    });
  } else if (RESEND_API_KEY !== undefined && PASSWORD_RESET_FROM !== undefined) {
    passwordResetMailer = createPasswordResetMailer({
      publicOrigin: PASSWORD_RESET_PUBLIC_ORIGIN,
      apiKey: RESEND_API_KEY,
      from: PASSWORD_RESET_FROM,
    });
  }
}
const memoryAccounts = new InMemoryAccountRepository();

const app = createApp({
  ...(config.RENDER_GIT_COMMIT === undefined ? {} : { commit: config.RENDER_GIT_COMMIT }),
  places: new InMemoryPlaceRepository(dataset.places),
  menuOf: dataset.menuOf,
  planCatalog: catalogOf(dataset),
  loadPlanForecast: createForecastLoader(),
  ...(db === null
    ? {
        groups: new InMemoryGroupRepository(),
        trips: new InMemoryTripRepository(),
        plans: new InMemoryPlanRepository(),
        userPlaces: new InMemoryUserPlaceRepository(),
        sessions: new InMemorySessionStore((id) => memoryAccounts.passwordVersion(id)),
        accounts: memoryAccounts,
      }
    : {
        groups: new PostgresGroupRepository(db),
        trips: new PostgresTripRepository(db),
        plans: new PostgresPlanRepository(db),
        userPlaces: new PostgresUserPlaceRepository(db),
        sessions: new PostgresSessionStore(db),
        accounts: new PostgresAccountRepository(db),
      }),
  passwords: scryptHasher(),
  ...(passwordResetMailer === undefined ? {} : { passwordResetMailer }),
  cursorSecret: config.CURSOR_SECRET,
  modelClient,
  dailyPlanLimit: config.PLAN_DAILY_LIMIT,
  webDistDir,
});

const storage = db === null ? 'data in memory, lost on restart' : 'data in Postgres';
app.listen(config.PORT, () => {
  console.log(
    `AI Travel Planner API on http://localhost:${config.PORT} (${dataset.places.length} places, ${storage})`,
  );
  if (GMAIL_USER === undefined && PASSWORD_RESET_FROM?.toLowerCase() === 'onboarding@resend.dev') {
    console.warn(
      'Password reset email uses the Resend test sender. For other recipients, set PASSWORD_RESET_FROM to an address on a verified domain.',
    );
  }
});
