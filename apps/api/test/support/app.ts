import type { Express } from 'express';
import request from 'supertest';
import { createApp, type Logger } from '../../src/app.js';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import type { PasswordResetMailer } from '../../src/auth/password-reset-email.js';
import { scryptHasher } from '../../src/auth/passwords.js';
import { InMemorySessionStore } from '../../src/auth/sessions.js';
import type { MenuItem } from '../../src/data/dataset.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository, type PlaceRepository } from '../../src/places/repository.js';
import { InMemoryOpsStore } from '../../src/ops/store.js';
import { Telemetry } from '../../src/ops/telemetry.js';
import { FakePlanAgent, type PlanAgent } from '../../src/plans/agent.js';
import type { ModelClient } from '../../src/plans/model-client.js';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import type { Forecast } from '../../src/plans/forecast.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { CHECK_INS, DEFAULT_NOW, GROUPS, PLACES, SESSIONS, WANT_TO_GO } from './fixtures.js';

export interface Clock {
  now: () => Date;
  set: (iso: string) => void;
  advance: (ms: number) => void;
}

export interface TestApp {
  app: Express;
  clock: Clock;
  places: InMemoryPlaceRepository;
  userPlaces: InMemoryUserPlaceRepository;
  accounts: InMemoryAccountRepository;
  logged: unknown[];
  telemetry: Telemetry;
  /** The JSON lines that the telemetry wrote, as the server writes them to stdout. */
  stdout: string[];
}

export interface TestAppOptions {
  /** Replaces the fixture places, for example with a repository that throws. */
  placeRepository?: PlaceRepository;
  menuOf?: (placeId: string) => readonly MenuItem[];
  forecast?: Forecast | null;
  loadPlanForecast?: (now: Date) => Promise<Forecast>;
  planAgentFactory?: (
    defaultAgent: PlanAgent,
    context: { now: () => Date; telemetry: Telemetry },
  ) => PlanAgent;
  modelSpendCapUsd?: number;
  dailyPlanLimit?: number;
  passwordResetMailer?: PasswordResetMailer;
  /** The commit hash that the host gives the deploy (docs/contract/version.md). */
  commit?: string;
  modelClient?: ModelClient | null;
}

// One app per test: the fixture world, a clock the test controls, and a logger
// that records instead of printing.
export function makeTestApp(options: TestAppOptions = {}): TestApp {
  let current = new Date(DEFAULT_NOW).getTime();
  const clock: Clock = {
    now: () => new Date(current),
    set: (iso) => {
      current = new Date(iso).getTime();
    },
    advance: (ms) => {
      current += ms;
    },
  };

  const places = new InMemoryPlaceRepository(PLACES);
  const userPlaces = new InMemoryUserPlaceRepository();
  for (const [userId, placeId] of CHECK_INS) userPlaces.checkIn(userId, placeId);
  for (const [userId, placeId] of WANT_TO_GO) userPlaces.addWantToGo(userId, placeId);

  // A low scrypt cost keeps the tests fast. Production uses the cost of src/auth/passwords.ts.
  const accounts = new InMemoryAccountRepository();
  const passwords = scryptHasher({ N: 1024, r: 8, p: 1 });

  const logged: unknown[] = [];
  const logger: Logger = {
    error: (_message, error) => {
      logged.push(error);
    },
  };

  const stdout: string[] = [];
  const telemetry = new Telemetry({
    store: new InMemoryOpsStore(),
    now: clock.now,
    write: (line) => stdout.push(line),
  });

  const placeRepo = options.placeRepository ?? places;
  const defaultAgent = new FakePlanAgent(placeRepo);
  const planAgent =
    options.planAgentFactory === undefined
      ? defaultAgent
      : options.planAgentFactory(defaultAgent, { now: clock.now, telemetry });

  const app = createApp({
    places: placeRepo,
    ...(options.menuOf === undefined ? {} : { menuOf: options.menuOf }),
    groups: new InMemoryGroupRepository(GROUPS),
    userPlaces,
    sessions: new InMemorySessionStore((id) => accounts.passwordVersion(id), SESSIONS),
    accounts,
    passwords,
    ...(options.passwordResetMailer === undefined
      ? {}
      : { passwordResetMailer: options.passwordResetMailer }),
    cursorSecret: 'contract-test-cursor-secret-0123456789abcdef',
    planCatalog: fixtureCatalog(),
    planAgent,
    ...(options.modelClient === undefined ? {} : { modelClient: options.modelClient }),
    ...(options.dailyPlanLimit === undefined ? {} : { dailyPlanLimit: options.dailyPlanLimit }),
    forecast: options.forecast ?? null,
    ...(options.loadPlanForecast === undefined
      ? {}
      : { loadPlanForecast: options.loadPlanForecast }),
    ...(options.commit === undefined ? {} : { commit: options.commit }),
    ...(options.modelSpendCapUsd === undefined
      ? {}
      : { modelSpendCapUsd: options.modelSpendCapUsd }),
    telemetry,
    now: clock.now,
    logger,
  });
  return { app, clock, places, userPlaces, accounts, logged, telemetry, stdout };
}

function fixtureCatalog(): PlanCatalog {
  const byId = new Map(PLACES.map((p) => [p.id, p]));
  const items = new Map(
    PLACES.map((p) => [
      `${p.id}-item`,
      {
        itemId: `${p.id}-item`,
        placeId: p.id,
        name: `${p.name} Item`,
        kind: 'food' as const,
        priceVnd: 40_000,
        unit: null,
      },
    ]),
  );
  items.set('nha-hang-sang-luxury', {
    itemId: 'nha-hang-sang-luxury',
    placeId: 'nha-hang-sang',
    name: 'Luxury Set',
    kind: 'food' as const,
    priceVnd: 80_000,
    unit: null,
  });
  return {
    place: (id) => byId.get(id),
    menuItem: (id) => items.get(id),
    travelTime: (fromId, toId) => {
      if (!byId.has(fromId) || !byId.has(toId)) return null;
      return fromId === toId ? { minutes: 0, distanceM: 0 } : { minutes: 20, distanceM: 3000 };
    },
  };
}

/** GET /v1/places with a raw query string, as a stranger's client would send it. */
export function getPlaces(app: Express, query = '', token?: string): request.Test {
  const req = request(app).get(query === '' ? '/v1/places' : `/v1/places?${query}`);
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}
