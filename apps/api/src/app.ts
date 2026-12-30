import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import express, { type ErrorRequestHandler, type Express } from 'express';
import type { AccountRepository } from './auth/accounts.js';
import {
  GmailPasswordResetError,
  PasswordResetProviderError,
  type PasswordResetMailer,
} from './auth/password-reset-email.js';
import type { PasswordHasher } from './auth/passwords.js';
import { authRouter, meRouter } from './auth/routes.js';
import type { SessionStore } from './auth/sessions.js';
import { InMemoryCompanionRepository, type CompanionRepository } from './companions/repository.js';
import { companionsRouter } from './companions/routes.js';
import type { MenuItem } from './data/dataset.js';
import type { GroupRepository } from './groups/repository.js';
import { groupsRouter, invitesRouter } from './groups/routes.js';
import { INTERNAL_DETAIL, sendProblem } from './http/problem.js';
import { opsRouter } from './ops/routes.js';
import { InMemoryOpsStore } from './ops/store.js';
import { Telemetry } from './ops/telemetry.js';
import { InMemoryReportRepository, type ReportRepository } from './reports/repository.js';
import type { PlaceRepository } from './places/repository.js';
import { InMemoryPlaceReviewRepository, type PlaceReviewRepository } from './places/reviews.js';
import { placesRouter } from './places/routes.js';
import { InMemoryPostRepository, type PostRepository } from './posts/repository.js';
import { postsRouter } from './posts/routes.js';
import {
  FakePlanAgent,
  ModelPlanAgent,
  type PlanAgent,
  type PlanAgentRunLog,
} from './plans/agent.js';
import type { PlanCatalog } from './plans/catalog.js';
import type { Forecast } from './plans/forecast.js';
import { ModelClientError, type ModelClient } from './plans/model-client.js';
import { type DailyPlanLimiter, InMemoryDailyPlanLimiter } from './plans/rate-limit.js';
import {
  InMemoryPlanRepository,
  InMemoryTripRepository,
  type PlanRepository,
  type TripRepository,
} from './plans/repository.js';
import { groupTripsRouter, plansRouter, tripsRouter } from './plans/routes.js';
import type { UserPlaceRepository } from './users/user-places.js';
import { userPlacesRouter } from './users/user-places-routes.js';

export interface Logger {
  error(message: string, error: unknown): void;
}

export interface AppDeps {
  places: PlaceRepository;
  groups: GroupRepository;
  userPlaces: UserPlaceRepository;
  sessions: SessionStore;
  accounts: AccountRepository;
  passwords: PasswordHasher;
  passwordResetMailer?: PasswordResetMailer;
  /** Signs paging cursors. At least 32 characters. */
  cursorSecret: string;
  menuOf?: (placeId: string) => readonly MenuItem[];
  trips?: TripRepository;
  plans?: PlanRepository;
  planCatalog?: PlanCatalog;
  planAgent?: PlanAgent;
  modelClient?: ModelClient | null;
  onPlanRunLog?: (log: PlanAgentRunLog) => void;
  planLimiter?: DailyPlanLimiter;
  dailyPlanLimit?: number;
  forecast?: Forecast | null;
  loadPlanForecast?: (now: Date) => Promise<Forecast>;
  /** Optional directory containing the built web static bundle (`apps/web/dist`). */
  webDistDir?: string;
  /** The commit hash of the deploy, from the host (docs/contract/version.md). */
  commit?: string;
  /** The structured log, the trace store and the SLO alert (docs/contract/ops.md). */
  telemetry?: Telemetry;
  /** The spending cap of the model key in US dollars, for the dashboard. */
  modelSpendCapUsd?: number;
  /** Reports of a problem on a stop (docs/contract/reports.md). */
  reports?: ReportRepository;
  /** Travel companions (docs/contract/companions.md). */
  companions?: CompanionRepository;
  /** Place reviews (docs/contract/user-places.md). */
  reviews?: PlaceReviewRepository;
  /** Moments, admin-approved business ads, likes and comments (docs/contract/posts.md). */
  posts?: PostRepository;
  now?: () => Date;
  logger?: Logger;
}

export function createApp(deps: AppDeps): Express {
  const now = deps.now ?? (() => new Date());
  const telemetry = deps.telemetry ?? new Telemetry({ store: new InMemoryOpsStore(), now });
  const reports = deps.reports ?? new InMemoryReportRepository();
  const companions = deps.companions ?? new InMemoryCompanionRepository(deps.accounts);
  const reviews = deps.reviews ?? new InMemoryPlaceReviewRepository(deps.accounts);
  const posts = deps.posts ?? new InMemoryPostRepository(deps.accounts);
  const logger = deps.logger ?? telemetry;
  const app = express();
  app.disable('x-powered-by');
  // Behind Render's single reverse proxy, trust one hop so X-Forwarded-Proto sets req.secure
  // and session cookies receive the Secure attribute over HTTPS.
  app.set('trust proxy', 1);
  // Each route reads its own query string with URLSearchParams, so that
  // `type[]=x` or `a[b]=c` never turns into an array or an object.
  app.set('query parser', false);

  const auth = {
    accounts: deps.accounts,
    sessions: deps.sessions,
    passwords: deps.passwords,
    ...(deps.passwordResetMailer === undefined
      ? {}
      : { passwordResetMailer: deps.passwordResetMailer }),
    onPasswordResetEmailError: (error: unknown) => {
      if (error instanceof GmailPasswordResetError) {
        logger.error('Password reset email delivery failed', { gmailReason: error.reason });
        return;
      }
      const detail =
        error instanceof PasswordResetProviderError ? { resendStatus: error.status } : null;
      logger.error('Password reset email delivery failed', detail);
    },
    now,
  };

  const v1 = express.Router();
  const commit = deps.commit ?? null;
  v1.get('/version', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ commit, shortCommit: commit === null ? null : commit.slice(0, 7) });
  });
  v1.use('/auth', authRouter(auth));
  v1.use('/me', meRouter(auth));
  v1.use(
    '/me',
    userPlacesRouter({
      places: deps.places,
      userPlaces: deps.userPlaces,
      sessions: deps.sessions,
      now,
    }),
  );
  const groups = {
    groups: deps.groups,
    accounts: deps.accounts,
    sessions: deps.sessions,
    now,
  };
  v1.use('/groups', groupsRouter(groups));
  v1.use('/invites', invitesRouter(groups));
  v1.use(
    '/companions',
    companionsRouter({
      companions,
      accounts: deps.accounts,
      sessions: deps.sessions,
      modelClient: deps.modelClient ?? null,
      telemetry,
      now,
    }),
  );
  v1.use(
    '/posts',
    postsRouter({
      posts,
      places: deps.places,
      sessions: deps.sessions,
      now,
    }),
  );
  const planDeps = {
    trips: deps.trips ?? new InMemoryTripRepository(),
    plans: deps.plans ?? new InMemoryPlanRepository(),
    groups: deps.groups,
    accounts: deps.accounts,
    sessions: deps.sessions,
    catalog: deps.planCatalog ?? {
      place: () => undefined,
      menuItem: () => undefined,
      travelTime: () => null,
    },
    agent:
      deps.planAgent ??
      (deps.modelClient != null
        ? new ModelPlanAgent({
            modelClient: deps.modelClient,
            toolDeps: {
              accounts: deps.accounts,
              userPlaces: deps.userPlaces,
              groups: deps.groups,
              places: deps.places,
              menuOf: deps.menuOf ?? (() => []),
            },
            now,
            onRunLog: (log) => {
              telemetry.recordAgentLog(log);
              deps.onPlanRunLog?.(log);
            },
            onRunFailed: (log) => {
              telemetry.recordAgentLog(log);
            },
          })
        : new FakePlanAgent(deps.places)),
    loadForecast: deps.loadPlanForecast ?? (() => Promise.resolve(deps.forecast ?? null)),
    planLimiter: deps.planLimiter ?? new InMemoryDailyPlanLimiter(deps.dailyPlanLimit ?? 20),
    telemetry,
    reports,
    now,
  };
  v1.use('/groups/:groupId/trips', groupTripsRouter(planDeps));
  v1.use('/trips', tripsRouter(planDeps));
  v1.use('/plans', plansRouter(planDeps));
  v1.use(
    '/ops',
    opsRouter({
      store: telemetry.store,
      reports,
      companions,
      sessions: deps.sessions,
      capUsd: deps.modelSpendCapUsd ?? null,
      now,
    }),
  );
  v1.use(
    placesRouter({
      places: deps.places,
      ...(deps.menuOf === undefined ? {} : { menuOf: deps.menuOf }),
      groups: deps.groups,
      userPlaces: deps.userPlaces,
      reviews,
      sessions: deps.sessions,
      cursorSecret: deps.cursorSecret,
      now,
    }),
  );
  // Keep every unmatched `/v1/*` path returning RFC 9457 `not-found` even when the SPA is mounted.
  v1.use((_req, res) => {
    sendProblem(res, 'not-found', 'There is no such path under /v1.');
  });
  app.use('/v1', v1);

  mountWebAssets(app, deps.webDistDir, deps.commit ?? null);

  app.use((_req, res) => {
    sendProblem(res, 'not-found', 'There is no such path under /v1.');
  });

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    // docs/contract/plans.md, section 3: the provider refused or failed a call after the retries.
    // The log keeps the provider's text. The answer names only its HTTP status.
    if (error instanceof ModelClientError) {
      logger.error('Model call failed', error);
      const status = error.status === undefined ? '' : ` (HTTP ${String(error.status)})`;
      sendProblem(
        res,
        'model-unavailable',
        `The planning model did not answer${status}. Try again in a minute.`,
      );
      return;
    }
    logger.error('Unhandled error', error);
    sendProblem(res, 'internal', INTERNAL_DETAIL);
  };
  app.use(onError);

  return app;
}

/**
 * The page names the commit of the deploy in `<meta name="atp-commit">`, so that the footer shows
 * it with no request (docs/contract/version.md). Only a full lowercase hash goes into the page.
 */
export function withCommitMeta(html: string, commit: string | null): string {
  if (commit === null || !/^[0-9a-f]{40}$/.test(commit)) return html;
  return html.replace('</head>', `<meta name="atp-commit" content="${commit}" /></head>`);
}

function mountWebAssets(app: Express, webDistDir: string | undefined, commit: string | null): void {
  if (webDistDir === undefined) return;
  const resolvedDist = path.resolve(webDistDir);
  const indexHtml = path.join(resolvedDist, 'index.html');
  if (!existsSync(indexHtml)) return;
  const page = withCommitMeta(readFileSync(indexHtml, 'utf8'), commit);

  app.use(
    '/assets',
    express.static(path.join(resolvedDist, 'assets'), { maxAge: '1y', immutable: true }),
  );
  app.use('/assets', (_req, res) => {
    res.sendStatus(404);
  });

  app.use(express.static(resolvedDist, { index: false }));

  app.get('/{*splat}', (req, res, next) => {
    if (path.extname(req.path) !== '') {
      next();
      return;
    }
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(page);
  });
}
