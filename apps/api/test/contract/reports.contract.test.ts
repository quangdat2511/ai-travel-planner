// docs/contract/reports.md: a report of a problem on a stop, linked to the run that built it.
import type { Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { ModelPlanAgent } from '../../src/plans/agent.js';
import { FakeModelClient } from '../../src/plans/model-client.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { makeTestApp } from '../support/app.js';
import { errorFields } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { PLACES, TOKENS } from '../support/fixtures.js';
import { world } from '../support/groups-contract.js';
import {
  confirmPlaces,
  createTrip,
  editPlan,
  expectPlan,
  expectTrip,
  savePlan,
  startPlan,
} from '../support/plans-contract.js';

const WINDOW = { title: 'Weekend', startDate: '2026-12-12', endDate: '2026-12-13' };
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?\+07:00$/;

const reportShape = z
  .object({
    id: z.string().min(1),
    planId: z.string(),
    tripId: z.string(),
    groupId: z.string(),
    reporterId: z.string(),
    dayIndex: z.int().min(0),
    stopIndex: z.int().min(0),
    date: z.iso.date(),
    placeId: z.string(),
    arrive: z.string().regex(/^\d{2}:\d{2}$/),
    leave: z.string().regex(/^\d{2}:\d{2}$/),
    reason: z.enum(['closed', 'wrong_price', 'too_far', 'not_a_fit']),
    note: z.string().nullable(),
    runId: z.string().nullable(),
    planRevision: z.int().min(1),
    createdAt: z.string().regex(INSTANT),
  })
  .strict();
type ReportView = z.infer<typeof reportShape>;

function auth(req: request.Test, token: string | undefined): request.Test {
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}

function report(app: Express, token: string | undefined, planId: string, body: unknown) {
  return auth(request(app).post(`/v1/plans/${planId}/reports`), token).send(
    body as Record<string, unknown>,
  );
}

function reportsOf(app: Express, token: string | undefined, planId: string) {
  return auth(request(app).get(`/v1/plans/${planId}/reports`), token);
}

function opsReports(app: Express, token: string | undefined, query = '') {
  return auth(request(app).get(`/v1/ops/reports${query}`), token);
}

function expectReport(res: request.Response, status = 201): ReportView {
  expect(res.status).toBe(status);
  expect(res.headers['cache-control']).toBe('no-store');
  return reportShape.parse(res.body);
}

function expectItems(res: request.Response): ReportView[] {
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toBe('no-store');
  return z
    .object({ items: z.array(reportShape) })
    .strict()
    .parse(res.body).items;
}

function scheduleFor(memberId: string) {
  return {
    days: [
      {
        date: WINDOW.startDate,
        stops: [
          {
            placeId: 'banh-mi-anh',
            arrive: '08:00',
            leave: '09:00',
            items: [{ memberId, itemId: 'banh-mi-anh-item' }],
          },
        ],
      },
    ],
  };
}

/** An app whose agent answers 8 places, then the schedule, with no tool call. */
function agentApp() {
  let memberId = '';
  const modelClient = new FakeModelClient([
    {
      content: JSON.stringify({
        places: PLACES.slice(0, 8).map(({ id }) => ({ placeId: id, reason: 'Matches interests' })),
        dayFrame: null,
      }),
    },
    () => ({ content: JSON.stringify({ schedule: scheduleFor(memberId) }) }),
  ]);
  const test = makeTestApp({
    planAgentFactory: (_fallback, { now, telemetry }) =>
      new ModelPlanAgent({
        modelClient,
        toolDeps: {
          accounts: new InMemoryAccountRepository(),
          groups: new InMemoryGroupRepository(),
          userPlaces: new InMemoryUserPlaceRepository(),
          places: new InMemoryPlaceRepository(PLACES),
          menuOf: () => [],
        },
        now,
        onRunLog: (log) => {
          telemetry.recordAgentLog(log);
        },
      }),
  });
  return {
    ...test,
    setMember: (id: string) => {
      memberId = id;
    },
  };
}

async function savedAgentPlan() {
  const test = agentApp();
  const people = await world(test.app);
  test.setMember(people.an.account.id);
  const trip = expectTrip(
    await createTrip(test.app, people.an.token, people.group.id, WINDOW),
    201,
  );
  const proposed = expectPlan(await startPlan(test.app, people.an.token, trip.id, {}), 201);
  expectPlan(await confirmPlaces(test.app, people.an.token, proposed.id, {}));
  const saved = expectPlan(await savePlan(test.app, people.an.token, proposed.id, {}));
  return { ...test, ...people, saved };
}

describe('3 POST /v1/plans/{planId}/reports', () => {
  it('stores a report on a stop of an agent plan, linked to its build_schedule run', async () => {
    const { app, an, binh, saved, stdout, telemetry, clock } = await savedAgentPlan();
    clock.advance(60_000);
    const made = expectReport(
      await report(app, binh.token, saved.id, {
        dayIndex: 0,
        stopIndex: 0,
        reason: 'closed',
        note: '  Closed for repairs.  ',
      }),
    );
    expect(made).toMatchObject({
      planId: saved.id,
      tripId: saved.tripId,
      groupId: saved.groupId,
      reporterId: binh.account.id,
      dayIndex: 0,
      stopIndex: 0,
      date: WINDOW.startDate,
      placeId: 'banh-mi-anh',
      arrive: '08:00',
      leave: '09:00',
      reason: 'closed',
      note: 'Closed for repairs.',
      planRevision: saved.revision,
    });
    expect(made.runId).toMatch(new RegExp(`^${saved.id}\\.build\\.[0-9a-f]{8}$`));

    await telemetry.flush();
    const trace = await auth(request(app).get(`/v1/ops/plans/${saved.id}/trace`), TOKENS.admin);
    const runs = (trace.body as { runs: { runId: string; phase: string }[] }).runs;
    expect(runs.find((run) => run.phase === 'build_schedule')?.runId).toBe(made.runId);

    const logs = await auth(
      request(app).get(`/v1/ops/logs?id=${encodeURIComponent(made.runId ?? '')}`),
      TOKENS.admin,
    );
    const lines = (logs.body as { lines: { event: string; runId: string; attrs: unknown }[] })
      .lines;
    const line = lines.find((entry) => entry.event === 'report.created');
    expect(line).toMatchObject({
      runId: made.runId,
      attrs: { reportId: made.id, reason: 'closed', placeId: 'banh-mi-anh', dayIndex: 0 },
    });
    expect(JSON.stringify(lines)).not.toContain('repairs');
    expect(stdout.join('\n')).not.toContain('Closed for repairs');

    expect(expectItems(await reportsOf(app, an.token, saved.id))).toEqual([made]);
  });

  it('links a manual plan to its save run, and a plan with no run to null', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, WINDOW), 201);
    const draft = expectPlan(await startPlan(app, an.token, trip.id, { mode: 'manual' }), 201);
    expectProblem(
      await report(app, an.token, draft.id, { dayIndex: 0, stopIndex: 0, reason: 'too_far' }),
      'invalid-plan-state',
    );
    const edited = expectPlan(
      await editPlan(app, an.token, draft.id, { schedule: scheduleFor(an.account.id) }),
    );
    const beforeSave = expectReport(
      await report(app, an.token, draft.id, { dayIndex: 0, stopIndex: 0, reason: 'too_far' }),
    );
    expect(beforeSave).toMatchObject({ runId: null, note: null, planRevision: edited.revision });

    expectPlan(await savePlan(app, an.token, draft.id));
    const afterSave = expectReport(
      await report(app, an.token, draft.id, { dayIndex: 0, stopIndex: 0, reason: 'wrong_price' }),
    );
    expect(afterSave.runId).toMatch(new RegExp(`^${draft.id}\\.save\\.[0-9a-f]{8}$`));
    expect(expectItems(await reportsOf(app, an.token, draft.id))).toEqual([beforeSave, afterSave]);
  });

  it('keeps a draft private, and lets every member report on a saved plan', async () => {
    const { app } = makeTestApp();
    const { an, binh, chi, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, WINDOW), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const body = { dayIndex: 0, stopIndex: 0, reason: 'not_a_fit' };
    expectProblem(await report(app, an.token, proposed.id, body), 'invalid-plan-state');
    expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    expectProblem(await report(app, binh.token, proposed.id, body), 'plan-not-found');
    expectProblem(await reportsOf(app, binh.token, proposed.id), 'plan-not-found');
    expectProblem(await report(app, undefined, proposed.id, body), 'unauthenticated');
    expectProblem(await reportsOf(app, undefined, proposed.id), 'unauthenticated');
    expectProblem(await report(app, an.token, 'p-none', body), 'plan-not-found');

    expectPlan(await savePlan(app, an.token, proposed.id));
    expectReport(await report(app, binh.token, proposed.id, body));
    expectProblem(await report(app, chi.token, proposed.id, body), 'plan-not-found');
    expect(expectItems(await reportsOf(app, an.token, proposed.id))).toHaveLength(1);
  });

  it('names each wrong field, including a stop that the schedule does not have', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, WINDOW), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    const stops = draft.schedule?.days[0]?.stops.length ?? 0;
    const days = draft.schedule?.days.length ?? 0;
    const cases: [unknown, string[]][] = [
      [{}, ['dayIndex', 'reason', 'stopIndex']],
      [{ dayIndex: days, stopIndex: 0, reason: 'closed' }, ['dayIndex']],
      [{ dayIndex: 0, stopIndex: stops, reason: 'closed' }, ['stopIndex']],
      [{ dayIndex: -1, stopIndex: 0.5, reason: 'closed' }, ['dayIndex', 'stopIndex']],
      [{ dayIndex: 0, stopIndex: 0, reason: 'dirty' }, ['reason']],
      [{ dayIndex: 0, stopIndex: 0, reason: 'closed', note: '   ' }, ['note']],
      [{ dayIndex: 0, stopIndex: 0, reason: 'closed', note: 'x'.repeat(501) }, ['note']],
      [{ dayIndex: 0, stopIndex: 0, reason: 'closed', note: 5 }, ['note']],
      [{ dayIndex: 0, stopIndex: 0, reason: 'closed', userId: 'u-x' }, ['userId']],
    ];
    for (const [body, fields] of cases) {
      const res = await report(app, an.token, draft.id, body);
      expectProblem(res, 'validation');
      expect(errorFields(res), JSON.stringify(body)).toEqual(fields);
    }
    expect(
      expectReport(
        await report(app, an.token, draft.id, {
          dayIndex: 0,
          stopIndex: 0,
          reason: 'closed',
          note: 'x'.repeat(500),
        }),
      ).note,
    ).toHaveLength(500);
    expect(expectItems(await reportsOf(app, an.token, draft.id))).toHaveLength(1);
  });
});

describe('5 GET /v1/ops/reports', () => {
  it('lists the reports of all plans for an admin, newest first, with a limit', async () => {
    const { app, binh, saved, clock } = await savedAgentPlan();
    const first = expectReport(
      await report(app, binh.token, saved.id, { dayIndex: 0, stopIndex: 0, reason: 'closed' }),
    );
    clock.advance(1000);
    const second = expectReport(
      await report(app, binh.token, saved.id, { dayIndex: 0, stopIndex: 0, reason: 'too_far' }),
    );
    expect(expectItems(await opsReports(app, TOKENS.admin))).toEqual([second, first]);
    expect(expectItems(await opsReports(app, TOKENS.admin, '?limit=1'))).toEqual([second]);
    expect(expectItems(await opsReports(app, TOKENS.admin, '?limit=200'))).toHaveLength(2);
    for (const limit of ['0', '201', 'x', '1.5']) {
      const res = await opsReports(app, TOKENS.admin, `?limit=${limit}`);
      expectProblem(res, 'validation');
      expect(errorFields(res)).toEqual(['limit']);
    }
  });

  it('answers 401 without a session, 403 to other roles and 405 to another method', async () => {
    const { app } = makeTestApp();
    expectProblem(await opsReports(app, undefined), 'unauthenticated');
    expectProblem(await opsReports(app, TOKENS.an), 'forbidden');
    expectProblem(await opsReports(app, TOKENS.business), 'forbidden');
    const res = await auth(request(app).post('/v1/ops/reports'), TOKENS.admin);
    expectProblem(res, 'method-not-allowed');
    expect(res.headers.allow).toBe('GET');
  });
});
