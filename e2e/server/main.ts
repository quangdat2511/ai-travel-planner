import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { createApp } from '../../apps/api/src/app.js';
import { PostgresAccountRepository } from '../../apps/api/src/auth/accounts.js';
import { scryptHasher } from '../../apps/api/src/auth/passwords.js';
import { parseSeedFile, seedAccounts } from '../../apps/api/src/auth/seed.js';
import { PostgresSessionStore } from '../../apps/api/src/auth/sessions.js';
import { PostgresCompanionRepository } from '../../apps/api/src/companions/repository.js';
import { loadConfig } from '../../apps/api/src/config.js';
import { loadDataset } from '../../apps/api/src/data/dataset.js';
import type { Db, SqlClient } from '../../apps/api/src/db/db.js';
import { migrateUp, readMigrations } from '../../apps/api/src/db/migrate.js';
import { PostgresGroupRepository } from '../../apps/api/src/groups/repository.js';
import { PostgresOpsStore } from '../../apps/api/src/ops/store.js';
import { Telemetry } from '../../apps/api/src/ops/telemetry.js';
import { InMemoryPlaceRepository } from '../../apps/api/src/places/repository.js';
import { PostgresPlaceReviewRepository } from '../../apps/api/src/places/reviews.js';
import { catalogOf } from '../../apps/api/src/plans/catalog.js';
import {
  buildForecast,
  forecastWindow,
  type HourlyRain,
} from '../../apps/api/src/plans/forecast.js';
import { createModelClient } from '../../apps/api/src/plans/model-client.js';
import { RetryingModelClient } from '../../apps/api/src/plans/model-retry.js';
import {
  PostgresPlanRepository,
  PostgresTripRepository,
} from '../../apps/api/src/plans/repository.js';
import { dateOfDayNumber, dayNumberOf } from '../../apps/api/src/plans/time.js';
import { PostgresPostRepository } from '../../apps/api/src/posts/repository.js';
import { PostgresReportRepository } from '../../apps/api/src/reports/repository.js';
import { PostgresUserPlaceRepository } from '../../apps/api/src/users/user-places.js';
import { createFakeModel, INCOMPLETE_PLACE_ID } from './fake-model.js';

// The server under test. It is the wiring of apps/api/src/server.ts, with the real migrations, SQL,
// dataset, agent and web build. Three things differ, so that a test needs no network:
//   - Postgres runs inside the process (PGlite), empty at the start.
//   - The model client is the real one, but it calls the fake model of fake-model.ts.
//   - The forecast is fixed: one rainy afternoon, and dry hours elsewhere.
// It prints one JSON line, `ServerInfo`, when it is ready.

export interface ServerInfo {
  url: string;
  modelUrl: string;
  /** A date inside the forecast with no rain. */
  dryDate: string;
  /** A date with a 90% chance of rain from 12:00 to 18:00. */
  rainyDate: string;
}

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

function clientOf(pg: PGlite | Transaction): SqlClient {
  return {
    query: async <Row extends object>(text: string, params: readonly unknown[] = []) =>
      (await pg.query<Row>(text, [...params])).rows,
    exec: async (sql) => {
      await pg.exec(sql);
    },
  };
}

const pg = await PGlite.create();
const db: Db = {
  ...clientOf(pg),
  transaction: (fn) => pg.transaction((tx) => fn(clientOf(tx))),
  close: () => pg.close(),
};
await migrateUp(db, await readMigrations());

const fakeModel = createFakeModel();
await new Promise<void>((resolve) => fakeModel.listen(0, '127.0.0.1', resolve));
const modelUrl = `http://127.0.0.1:${String((fakeModel.address() as AddressInfo).port)}`;

const config = loadConfig({
  CURSOR_SECRET: 'x'.repeat(32),
  OPENROUTER_API_KEY: 'xxxxxxxxxxxxxxxx',
  OPENROUTER_BASE_URL: modelUrl,
  MODEL_SPEND_CAP_USD: '1',
});
const model = createModelClient(config);
if (model === null) throw new Error('The model client needs a key.');

const today = forecastWindow(new Date()).firstDay;
const dayAfter = (days: number) => dateOfDayNumber(dayNumberOf(today) + days);
const dryDate = dayAfter(1);
const rainyDate = dayAfter(3);
const hours: HourlyRain[] = Array.from({ length: 7 * 24 }, (_, index) => {
  const date = dayAfter(Math.floor(index / 24));
  const hour = index % 24;
  const rainy = date === rainyDate && hour >= 12 && hour < 18;
  return { date, hour, probabilityPercent: rainy ? 90 : 5 };
});

const dataset = await loadDataset(path('../../data'));
const [template] = dataset.places;
if (template === undefined) throw new Error('The dataset is empty.');
// The shared dataset has no incomplete place, so rule P4 needs one of our own.
const incomplete = {
  ...template,
  id: INCOMPLETE_PLACE_ID,
  name: 'Bảo tàng thiếu giờ mở cửa',
  openingHours: null,
  menuItemCount: 0,
};
const places = [...dataset.places, incomplete];

const accounts = new PostgresAccountRepository(db);
const passwords = scryptHasher();
// Only a seed gives the roles business and admin (docs/contract/auth.md).
await seedAccounts(
  parseSeedFile(
    (['business', 'admin'] as const).map((role) => ({
      email: `${role}@example.test`,
      displayName: role === 'business' ? 'Quán Cà Phê Thử' : 'Quản trị viên',
      password: 'a pass phrase for tests',
      role,
      interests: [],
    })),
  ),
  { accounts, passwords, now: () => new Date(), newId: () => crypto.randomUUID() },
);

const app = createApp({
  commit: 'e2e0'.repeat(10),
  places: new InMemoryPlaceRepository(places),
  menuOf: dataset.menuOf,
  planCatalog: catalogOf({ ...dataset, places }),
  loadPlanForecast: () => Promise.resolve(buildForecast(hours)),
  groups: new PostgresGroupRepository(db),
  trips: new PostgresTripRepository(db),
  plans: new PostgresPlanRepository(db),
  reports: new PostgresReportRepository(db),
  companions: new PostgresCompanionRepository(db),
  reviews: new PostgresPlaceReviewRepository(db),
  posts: new PostgresPostRepository(db),
  userPlaces: new PostgresUserPlaceRepository(db),
  sessions: new PostgresSessionStore(db),
  accounts,
  passwords,
  cursorSecret: config.CURSOR_SECRET,
  modelClient: new RetryingModelClient(model),
  dailyPlanLimit: config.PLAN_DAILY_LIMIT,
  telemetry: new Telemetry({ store: new PostgresOpsStore(db) }),
  modelSpendCapUsd: 1,
  webDistDir: path('../../apps/web/dist'),
});

const server = app.listen(0, '127.0.0.1', () => {
  const info: ServerInfo = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    modelUrl,
    dryDate,
    rainyDate,
  };
  process.stdout.write(`${JSON.stringify(info)}\n`);
});
