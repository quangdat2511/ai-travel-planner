// docs/contract/plans.md: trips, two-step confirmation, privacy before Save, and validator at Save.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildForecast, createForecastLoader } from '../../src/plans/forecast.js';
import type { PlanAgent } from '../../src/plans/agent.js';
import { ModelClientError } from '../../src/plans/model-client.js';
import { PLAN_TOOL_DEFINITIONS } from '../../src/plans/tools.js';
import { makeTestApp } from '../support/app.js';
import { AN, BINH, errorFields, signedUp } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { CHI, createGroup, expectMember, putCap, world } from '../support/groups-contract.js';
import {
  confirmPlaces,
  createTrip,
  editPlan,
  expectPlan,
  expectPlanList,
  expectTrip,
  getPlan,
  getTrip,
  listPlans,
  listTrips,
  savePlan,
  startPlan,
} from '../support/plans-contract.js';

const TRIP_BODY = {
  title: 'Saigon Weekend',
  startDate: '2026-12-12',
  endDate: '2026-12-13',
};

describe('5.1-5.3 Trips', () => {
  it('creates, lists, and gets a trip for group members only', async () => {
    const { app } = makeTestApp();
    const { an, binh, chi, group } = await world(app);

    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    expect(trip.groupId).toBe(group.id);
    expect(trip.createdBy).toBe(an.account.id);

    const listed = await listTrips(app, binh.token, group.id);
    expect(listed.status).toBe(200);
    const items = (listed.body as { items: unknown[] }).items;
    expect(items).toEqual([trip]);

    expect(expectTrip(await getTrip(app, binh.token, trip.id))).toEqual(trip);

    const outside = await getTrip(app, chi.token, trip.id);
    const missing = await getTrip(app, chi.token, 't-missing');
    expectProblem(outside, 'trip-not-found');
    expectProblem(missing, 'trip-not-found');
    expect(outside.body).toEqual(missing.body);
  });

  it('rejects unauthenticated and invalid trip requests', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);

    expectProblem(await createTrip(app, undefined, group.id, TRIP_BODY), 'unauthenticated');
    expectProblem(
      await createTrip(app, an.token, group.id, {
        title: 'Bad',
        startDate: '2026-12-15',
        endDate: '2026-12-12',
      }),
      'validation',
    );
  });
});

describe('5.4-5.7 Two-step confirmation and privacy before Save', () => {
  it('builds no schedule until the creator confirms the places', async () => {
    let buildCalls = 0;
    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        proposePlaces: (input) => inner.proposePlaces(input),
        buildSchedule(input) {
          buildCalls += 1;
          return inner.buildSchedule(input);
        },
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const schedule = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [{ placeId: 'banh-mi-anh', arrive: '08:00', leave: '09:00', items: [] }],
        },
      ],
    };

    expectProblem(await editPlan(app, an.token, proposed.id, { schedule }), 'invalid-plan-state');
    expectProblem(await savePlan(app, an.token, proposed.id, { schedule }), 'invalid-plan-state');
    expect(expectPlan(await getPlan(app, an.token, proposed.id))).toMatchObject({
      status: 'proposed',
      schedule: null,
      cost: null,
      savedAt: null,
    });
    expect(buildCalls).toBe(0);

    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    expect(draft.status).toBe('draft');
    expect(draft.schedule).not.toBeNull();
    expect(buildCalls).toBe(1);
  });

  it('proposes 8-12 places and does not run the agent twice for the same Idempotency-Key', async () => {
    let proposeCalls = 0;
    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        async proposePlaces(input) {
          proposeCalls += 1;
          return inner.proposePlaces(input);
        },
        buildSchedule: (input) => inner.buildSchedule(input),
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const first = expectPlan(
      await startPlan(app, an.token, trip.id, { prompt: 'Food and culture' }, 'idem-1'),
      201,
    );
    expect(first.status).toBe('proposed');
    expect(first.proposedPlaces.length).toBeGreaterThanOrEqual(8);
    expect(first.proposedPlaces.length).toBeLessThanOrEqual(12);
    expect(first.schedule).toBeNull();
    expect(first.cost).toBeNull();
    expect(first.savedAt).toBeNull();

    const replay = expectPlan(
      await startPlan(app, an.token, trip.id, { prompt: 'Food and culture' }, 'idem-1'),
      200,
    );
    expect(replay.id).toBe(first.id);
    expect(proposeCalls).toBe(1);

    const conflict = await startPlan(
      app,
      an.token,
      trip.id,
      { prompt: 'Different prompt' },
      'idem-1',
    );
    expectProblem(conflict, 'invalid-plan-state');
  });

  it('rejects malformed JSON on POST /plans and POST /save with 400 validation', async () => {
    let proposeCalls = 0;
    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        async proposePlaces(input) {
          proposeCalls += 1;
          return inner.proposePlaces(input);
        },
        buildSchedule: (input) => inner.buildSchedule(input),
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const brokenStart = await request(app)
      .post(`/v1/trips/${trip.id}/plans`)
      .set('Authorization', `Bearer ${an.token}`)
      .set('Content-Type', 'application/json')
      .send('{broken');
    expectProblem(brokenStart, 'validation');
    expect(errorFields(brokenStart)).toEqual(['body']);
    expect(proposeCalls).toBe(0);
    expect(expectPlanList(await listPlans(app, an.token, trip.id))).toEqual([]);

    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));

    const brokenSave = await request(app)
      .post(`/v1/plans/${draft.id}/save`)
      .set('Authorization', `Bearer ${an.token}`)
      .set('Content-Type', 'application/json')
      .send('{broken');
    expectProblem(brokenSave, 'validation');
    expect(errorFields(brokenSave)).toEqual(['body']);
    expect(expectPlan(await getPlan(app, an.token, draft.id)).status).toBe('draft');
  });

  it('resolves concurrent requests with the same Idempotency-Key without 500', async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let calls = 0;
    let bothInFlight!: () => void;
    const ready = new Promise<void>((resolve) => {
      bothInFlight = resolve;
    });

    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        async proposePlaces(input) {
          calls += 1;
          const callIndex = calls;
          if (callIndex === 2) bothInFlight();
          await new Promise<void>((resolve) => {
            if (callIndex === 1) releaseFirst = resolve;
            else releaseSecond = resolve;
          });
          return inner.proposePlaces(input);
        },
        buildSchedule: (input) => inner.buildSchedule(input),
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    // Same body: first wins with 201, second replays with 200 and the same plan id.
    const sameReq1 = Promise.resolve(
      startPlan(app, an.token, trip.id, { prompt: 'Food' }, 'race-same'),
    );
    const sameReq2 = Promise.resolve(
      startPlan(app, an.token, trip.id, { prompt: 'Food' }, 'race-same'),
    );
    await ready;
    releaseFirst();
    await Promise.race([sameReq1, sameReq2]);
    releaseSecond();
    const [sameRes1, sameRes2] = await Promise.all([sameReq1, sameReq2]);
    expect([sameRes1.status, sameRes2.status].sort()).toEqual([200, 201]);
    const sameFirst = expectPlan(sameRes1.status === 201 ? sameRes1 : sameRes2, 201);
    const sameSecond = expectPlan(sameRes1.status === 200 ? sameRes1 : sameRes2, 200);
    expect(sameSecond.id).toBe(sameFirst.id);
    expect(expectPlanList(await listPlans(app, an.token, trip.id))).toHaveLength(1);

    // Different body: first wins with 201, second gets 409 invalid-plan-state.
    calls = 0;
    let bothConflictInFlight!: () => void;
    const conflictReady = new Promise<void>((resolve) => {
      bothConflictInFlight = resolve;
    });
    let releaseConflict1!: () => void;
    let releaseConflict2!: () => void;
    const { app: conflictApp } = makeTestApp({
      planAgentFactory: (inner) => ({
        async proposePlaces(input) {
          calls += 1;
          const callIndex = calls;
          if (callIndex === 2) bothConflictInFlight();
          await new Promise<void>((resolve) => {
            if (callIndex === 1) releaseConflict1 = resolve;
            else releaseConflict2 = resolve;
          });
          return inner.proposePlaces(input);
        },
        buildSchedule: (input) => inner.buildSchedule(input),
      }),
    });
    const conflictWorld = await world(conflictApp);
    const conflictTrip = expectTrip(
      await createTrip(conflictApp, conflictWorld.an.token, conflictWorld.group.id, TRIP_BODY),
      201,
    );
    const diffReq1 = Promise.resolve(
      startPlan(
        conflictApp,
        conflictWorld.an.token,
        conflictTrip.id,
        { prompt: 'Food' },
        'race-diff',
      ),
    );
    const diffReq2 = Promise.resolve(
      startPlan(
        conflictApp,
        conflictWorld.an.token,
        conflictTrip.id,
        { prompt: 'Museums' },
        'race-diff',
      ),
    );
    await conflictReady;
    releaseConflict1();
    await Promise.race([diffReq1, diffReq2]);
    releaseConflict2();
    const [diffRes1, diffRes2] = await Promise.all([diffReq1, diffReq2]);
    expect([diffRes1.status, diffRes2.status].sort()).toEqual([201, 409]);
    const winner = expectPlan(diffRes1.status === 201 ? diffRes1 : diffRes2, 201);
    expectProblem(diffRes1.status === 409 ? diffRes1 : diffRes2, 'invalid-plan-state');
    expect(
      expectPlanList(await listPlans(conflictApp, conflictWorld.an.token, conflictTrip.id)).map(
        (p) => p.id,
      ),
    ).toEqual([winner.id]);
  });

  it('keeps proposed and draft plans invisible to other group members until Save', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const proposed = expectPlan(await startPlan(app, an.token, trip.id, { prompt: 'Fun' }), 201);

    // Second member sees nothing in list or direct get/confirm/edit/save before Save.
    const missingGet = await getPlan(app, binh.token, 'p-does-not-exist');
    const binhGetProposed = await getPlan(app, binh.token, proposed.id);
    expectProblem(binhGetProposed, 'plan-not-found');
    expect(binhGetProposed.body).toEqual(missingGet.body);
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([]);
    expectProblem(
      await confirmPlaces(app, binh.token, proposed.id, {
        pinnedPlaceIds: [],
        removedPlaceIds: [],
      }),
      'plan-not-found',
    );

    const pinnedId = proposed.proposedPlaces[0]?.placeId ?? '';
    const removedId = proposed.proposedPlaces[1]?.placeId ?? '';
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, {
        pinnedPlaceIds: [pinnedId],
        removedPlaceIds: [removedId],
      }),
    );
    expect(draft.status).toBe('draft');

    // Still invisible to Binh after confirmation 1.
    const binhGetDraft = await getPlan(app, binh.token, draft.id);
    expectProblem(binhGetDraft, 'plan-not-found');
    expect(binhGetDraft.body).toEqual(missingGet.body);
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([]);
    expectProblem(
      await editPlan(app, binh.token, draft.id, { schedule: draft.schedule }),
      'plan-not-found',
    );
    expectProblem(await savePlan(app, binh.token, draft.id), 'plan-not-found');

    // Creator can see their own draft.
    expect(expectPlanList(await listPlans(app, an.token, trip.id)).map((p) => p.id)).toEqual([
      draft.id,
    ]);

    // After Save, Binh can read the saved plan.
    const saved = expectPlan(await savePlan(app, an.token, draft.id));
    expect(saved.status).toBe('saved');
    expect(saved.savedAt).not.toBeNull();
    expect(expectPlan(await getPlan(app, binh.token, saved.id)).id).toBe(saved.id);
    expect(expectPlanList(await listPlans(app, binh.token, trip.id)).map((p) => p.id)).toEqual([
      saved.id,
    ]);
  });

  it('does not return another member’s draft when starting a plan with the same Idempotency-Key', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const body = { prompt: 'Food and culture' };
    const key = 'shared-client-key';
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, body, key), 201);
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    const ownPlan = expectPlan(await startPlan(app, binh.token, trip.id, body, key), 201);
    expect(ownPlan.id).not.toBe(draft.id);
    expect(ownPlan.createdBy).toBe(binh.account.id);
    expect(ownPlan.schedule).toBeNull();
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([ownPlan]);
  });

  it('includes pinned places and excludes removed places in the draft schedule', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);

    const pinnedId = proposed.proposedPlaces[2]?.placeId ?? '';
    const removedId = proposed.proposedPlaces[0]?.placeId ?? '';
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, {
        pinnedPlaceIds: [pinnedId],
        removedPlaceIds: [removedId],
      }),
    );

    const scheduledPlaces = (draft.schedule?.days ?? []).flatMap((d) =>
      d.stops.map((s) => s.placeId),
    );
    expect(scheduledPlaces).toContain(pinnedId);
    expect(scheduledPlaces).not.toContain(removedId);
  });

  it('rejects overlapping pin/remove lists and unknown places in confirm-places', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const id0 = proposed.proposedPlaces[0]?.placeId ?? '';

    const overlap = await confirmPlaces(app, an.token, proposed.id, {
      pinnedPlaceIds: [id0],
      removedPlaceIds: [id0],
    });
    expectProblem(overlap, 'validation');

    const unknown = await confirmPlaces(app, an.token, proposed.id, {
      pinnedPlaceIds: ['not-proposed'],
      removedPlaceIds: [],
    });
    expectProblem(unknown, 'validation');
  });

  it('preserves optional score on proposedPlaces in the plan response', async () => {
    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        async proposePlaces(input) {
          const base = await inner.proposePlaces(input);
          return {
            ...base,
            places: base.places.map((p, idx) => (idx === 0 ? { ...p, score: 8.5 } : p)),
          };
        },
        buildSchedule: (input) => inner.buildSchedule(input),
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    expect(proposed.proposedPlaces[0]?.score).toBe(8.5);
    expect(proposed.proposedPlaces[1]?.score).toBeUndefined();
  });
});

describe('5.8-5.9 Manual edit, idempotent Save, and validator V1-V5 at Save', () => {
  it('pressing Save twice shares only one schedule, and rejects unauthenticated or outsider calls', async () => {
    const { app, clock } = makeTestApp();
    const { an, binh, chi, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, { pinnedPlaceIds: [], removedPlaceIds: [] }),
    );

    expectProblem(await savePlan(app, undefined, draft.id), 'unauthenticated');
    expectProblem(await savePlan(app, chi.token, draft.id), 'plan-not-found');

    const firstSave = expectPlan(await savePlan(app, an.token, draft.id));
    clock.advance(60_000);
    const secondSave = expectPlan(
      await savePlan(app, an.token, draft.id, { schedule: firstSave.schedule }),
    );
    expect(secondSave).toEqual(firstSave);
    expectProblem(await savePlan(app, chi.token, firstSave.id), 'plan-not-found');
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([firstSave]);
  });

  it('runs the validator on a manually edited draft when saving', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    const cap = expectMember(
      await putCap(app, an.token, group.id, an.account.id, { spendingCapVnd: 50_000 }),
    );
    expect(cap.spendingCapVnd).toBe(50_000);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, { pinnedPlaceIds: [], removedPlaceIds: [] }),
    );

    const editedOverCap = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [
            {
              placeId: 'nha-hang-sang',
              arrive: '11:00',
              leave: '12:30',
              items: [{ memberId: an.account.id, itemId: 'nha-hang-sang-luxury' }],
            },
          ],
        },
      ],
    };
    const overCap = expectPlan(
      await editPlan(app, an.token, draft.id, { schedule: editedOverCap }),
    );
    expect(overCap.schedule).not.toEqual(draft.schedule);
    expect(overCap.schedule).toEqual(editedOverCap);
    expect(overCap.cost?.totalVnd).toBe(80_000);

    const refused = expectProblem(await savePlan(app, an.token, draft.id), 'plan-invalid');
    expect(refused.errors?.map(({ detail }) => detail.split(':')[0])).toEqual(['V4']);
    expect(expectPlan(await getPlan(app, an.token, draft.id))).toMatchObject({
      status: 'draft',
      schedule: editedOverCap,
      savedAt: null,
    });
    expectProblem(await getPlan(app, binh.token, draft.id), 'plan-not-found');
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([]);

    const editedValid = {
      days: [
        {
          date: '2026-12-12',
          stops: [
            {
              placeId: 'banh-mi-anh',
              arrive: '08:00',
              leave: '09:00',
              items: [{ memberId: an.account.id, itemId: 'banh-mi-anh-item' }],
            },
          ],
        },
      ],
    };
    const updated = expectPlan(await editPlan(app, an.token, draft.id, { schedule: editedValid }));
    expect(updated.cost?.totalVnd).toBe(40_000);

    const saved = expectPlan(await savePlan(app, an.token, draft.id));
    expect(saved.status).toBe('saved');
    expect(saved.schedule).toEqual(editedValid);
  });

  it('refuses invalid schedules sent straight to Save and names the rule in errors', async () => {
    const rainForecast = buildForecast([{ date: '2026-12-14', hour: 10, probabilityPercent: 80 }]);
    const { app, clock } = makeTestApp({ forecast: rainForecast });
    clock.set('2026-12-12T08:00:00+07:00');
    const an = await signedUp(app, AN);
    const binh = await signedUp(app, BINH);
    const chi = await signedUp(app, CHI);

    const createdGroup = await createGroup(app, an.token, {
      name: 'Budget Group',
      budgetVnd: 500_000,
    });
    const groupId = (createdGroup.body as { id: string }).id;
    const invite = await request(app)
      .post(`/v1/groups/${groupId}/invites`)
      .set('Authorization', `Bearer ${an.token}`);
    const inviteToken = (invite.body as { token: string }).token;
    await request(app)
      .post(`/v1/invites/${inviteToken}/accept`)
      .set('Authorization', `Bearer ${binh.token}`);
    // An sets lowest cap = 50,000 VND; Binh sets 200,000 VND.
    await request(app)
      .put(`/v1/groups/${groupId}/members/${an.account.id}/spending-cap`)
      .set('Authorization', `Bearer ${an.token}`)
      .send({ spendingCapVnd: 50_000 });
    await request(app)
      .put(`/v1/groups/${groupId}/members/${binh.account.id}/spending-cap`)
      .set('Authorization', `Bearer ${binh.token}`)
      .send({ spendingCapVnd: 200_000 });

    const trip = expectTrip(
      await createTrip(app, an.token, groupId, {
        title: 'Validation Trip',
        startDate: '2026-12-14',
        endDate: '2026-12-15',
      }),
      201,
    );
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, { pinnedPlaceIds: [], removedPlaceIds: [] }),
    );

    const cases: { name: string; rule: string; schedule: unknown }[] = [
      {
        name: 'invented place (V1)',
        rule: 'V1',
        schedule: {
          days: [
            {
              date: '2026-12-14',
              stops: [{ placeId: 'invented-place', arrive: '09:00', leave: '10:00', items: [] }],
            },
          ],
        },
      },
      {
        name: 'invented menu item (V1)',
        rule: 'V1',
        schedule: {
          days: [
            {
              date: '2026-12-14',
              stops: [
                {
                  placeId: 'banh-mi-anh',
                  arrive: '09:00',
                  leave: '10:00',
                  items: [{ memberId: an.account.id, itemId: 'invented-item' }],
                },
              ],
            },
          ],
        },
      },
      {
        name: 'closed place on Monday (V2)',
        rule: 'V2',
        schedule: {
          days: [
            {
              date: '2026-12-14', // Monday: bao-tang-mau is closed on Mondays (mon: [])
              stops: [{ placeId: 'bao-tang-mau', arrive: '09:00', leave: '10:30', items: [] }],
            },
          ],
        },
      },
      {
        name: 'gap shorter than motorbike travel time (V3)',
        rule: 'V3',
        schedule: {
          days: [
            {
              date: '2026-12-14',
              stops: [
                { placeId: 'banh-mi-anh', arrive: '08:00', leave: '09:00', items: [] },
                { placeId: 'ca-phe-den', arrive: '09:05', leave: '10:00', items: [] },
              ],
            },
          ],
        },
      },
      {
        name: 'member over lowest cap (V4)',
        rule: 'V4',
        schedule: {
          days: [
            {
              date: '2026-12-14',
              stops: [
                {
                  placeId: 'nha-hang-sang',
                  arrive: '11:00',
                  leave: '12:30',
                  items: [{ memberId: binh.account.id, itemId: 'nha-hang-sang-luxury' }],
                },
              ],
            },
          ],
        },
      },
      {
        name: 'outdoor stop above 60% rain (V5)',
        rule: 'V5',
        schedule: {
          days: [
            {
              date: '2026-12-14',
              stops: [{ placeId: 'cong-vien-xanh', arrive: '10:00', leave: '11:00', items: [] }],
            },
          ],
        },
      },
    ];

    for (const c of cases) {
      const res = await savePlan(app, an.token, draft.id, { schedule: c.schedule });
      expectProblem(res, 'plan-invalid');
      const errors = (res.body as { errors: { parameter: string; detail: string }[] }).errors;
      expect(errors.length, c.name).toBeGreaterThan(0);
      expect(
        errors.some((e) => e.detail.includes(c.rule)),
        c.name,
      ).toBe(true);
    }

    // Outsider still cannot save.
    expectProblem(await savePlan(app, chi.token, draft.id), 'plan-not-found');
    // Unknown field in save body is 400 validation.
    const badBody = await savePlan(app, an.token, draft.id, { extra: true });
    expectProblem(badBody, 'validation');
    expect(errorFields(badBody)).toEqual(['extra']);
  });

  it('rejects schedule day dates outside the trip range on edit and save (prevents V5 bypass)', async () => {
    const rainForecast = buildForecast([{ date: '2026-12-12', hour: 10, probabilityPercent: 85 }]);
    const { app, clock } = makeTestApp({ forecast: rainForecast });
    clock.set('2026-12-12T08:00:00+07:00');
    const { an, binh, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, { pinnedPlaceIds: [], removedPlaceIds: [] }),
    );

    const futureDateSchedule = {
      days: [
        {
          date: '2030-01-01',
          stops: [{ placeId: 'cong-vien-xanh', arrive: '10:00', leave: '11:00', items: [] }],
        },
      ],
    };
    const pastDateSchedule = {
      days: [
        {
          date: '2026-12-11',
          stops: [{ placeId: 'banh-mi-anh', arrive: '08:00', leave: '09:00', items: [] }],
        },
      ],
    };

    // PUT on draft rejects dates after endDate and before startDate.
    const editFuture = await editPlan(app, an.token, draft.id, { schedule: futureDateSchedule });
    expectProblem(editFuture, 'validation');
    expect(errorFields(editFuture)).toEqual(['schedule.days[0].date']);

    const editPast = await editPlan(app, an.token, draft.id, { schedule: pastDateSchedule });
    expectProblem(editPast, 'validation');
    expect(errorFields(editPast)).toEqual(['schedule.days[0].date']);

    // POST /save with replacement schedule cannot bypass V5 using a far-future date.
    const saveFuture = await savePlan(app, an.token, draft.id, { schedule: futureDateSchedule });
    expectProblem(saveFuture, 'validation');
    expect(errorFields(saveFuture)).toEqual(['schedule.days[0].date']);
    expect(expectPlan(await getPlan(app, an.token, draft.id)).status).toBe('draft');

    // Valid indoor schedule within [startDate, endDate] saves cleanly.
    const validSchedule = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [
            {
              placeId: 'banh-mi-anh',
              arrive: '08:00',
              leave: '09:00',
              items: [{ memberId: an.account.id, itemId: 'banh-mi-anh-item' }],
            },
          ],
        },
      ],
    };
    const saved = expectPlan(await savePlan(app, an.token, draft.id, { schedule: validSchedule }));
    expect(saved.status).toBe('saved');

    // PUT on saved plan also rejects out-of-range dates and leaves the saved schedule unchanged.
    const editSavedFuture = await editPlan(app, binh.token, saved.id, {
      schedule: futureDateSchedule,
      revision: saved.revision,
    });
    expectProblem(editSavedFuture, 'validation');
    expect(errorFields(editSavedFuture)).toEqual(['schedule.days[0].date']);
    expect(expectPlan(await getPlan(app, binh.token, saved.id)).schedule).toEqual(validSchedule);
  });

  it('checks the latest seven-day forecast on Save and keeps the draft private if it rains', async () => {
    let probability = 15;
    let available = true;
    const windows: string[][] = [];
    const loadPlanForecast = createForecastLoader(
      (url) => {
        const { searchParams } = new URL(url);
        windows.push([searchParams.get('start_date') ?? '', searchParams.get('end_date') ?? '']);
        return Promise.resolve({
          ok: available,
          status: available ? 200 : 503,
          json: () =>
            Promise.resolve({
              hourly: { time: ['2026-12-12T10:00'], precipitation_probability: [probability] },
            }),
        });
      },
      { retries: 0 },
    );
    const { app, clock } = makeTestApp({ loadPlanForecast });
    clock.set('2026-12-11T18:00:00Z');
    const { an, binh, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    const schedule = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [{ placeId: 'cong-vien-xanh', arrive: '10:00', leave: '11:00', items: [] }],
        },
      ],
    };
    expectPlan(await editPlan(app, an.token, draft.id, { schedule }));
    expect(windows).toEqual([['2026-12-12', '2026-12-18']]);

    // Advance past the cache TTL so Save fetches the latest forecast.
    clock.advance(16 * 60 * 1_000);
    probability = 80;
    const refused = expectProblem(await savePlan(app, an.token, draft.id), 'plan-invalid');
    expect(refused.errors?.map(({ detail }) => detail.split(':')[0])).toEqual(['V5']);
    expectProblem(await getPlan(app, binh.token, draft.id), 'plan-not-found');
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([]);

    // When Open-Meteo fails after TTL, the stale cached forecast (80% rain) still protects Save
    // instead of returning HTTP 500 internal.
    clock.advance(16 * 60 * 1_000);
    available = false;
    const refusedStale = expectProblem(await savePlan(app, an.token, draft.id), 'plan-invalid');
    expect(refusedStale.errors?.map(({ detail }) => detail.split(':')[0])).toEqual(['V5']);
    expect(expectPlanList(await listPlans(app, binh.token, trip.id))).toEqual([]);

    clock.advance(16 * 60 * 1_000);
    available = true;
    probability = 60;
    const saved = expectPlan(await savePlan(app, an.token, draft.id));
    expect(saved.schedule).toEqual(schedule);
    expect(expectPlan(await getPlan(app, binh.token, draft.id))).toEqual(saved);
    expect(windows).toHaveLength(4);
  });

  it('proceeds without HTTP 500 and logs a warning when Open-Meteo times out or fails on Save and Edit Together', async () => {
    const loadPlanForecast = createForecastLoader(
      () =>
        Promise.reject(
          new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
        ),
      { retries: 0 },
    );
    const { app, clock, stdout } = makeTestApp({ loadPlanForecast });
    clock.set('2026-12-11T18:00:00Z');
    const { an, binh, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    const outdoorSchedule = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [{ placeId: 'cong-vien-xanh', arrive: '10:00', leave: '11:00', items: [] }],
        },
      ],
    };
    expectPlan(await editPlan(app, an.token, draft.id, { schedule: outdoorSchedule }));

    // Save succeeds without HTTP 500 even when Open-Meteo times out and no cache exists.
    const saved = expectPlan(await savePlan(app, an.token, draft.id));
    expect(saved.status).toBe('saved');
    expect(saved.schedule).toEqual(outdoorSchedule);

    // Edit Together (PUT /v1/plans/:planId on saved plan) also succeeds without HTTP 500.
    const updatedSchedule = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [{ placeId: 'cong-vien-xanh', arrive: '11:00', leave: '12:00', items: [] }],
        },
      ],
    };
    const edited = expectPlan(
      await editPlan(app, binh.token, saved.id, {
        schedule: updatedSchedule,
        revision: saved.revision,
      }),
    );
    expect(edited.schedule).toEqual(updatedSchedule);
    expect(edited.revision).toBe(saved.revision + 1);

    const warnLogs = stdout
      .map((line) => JSON.parse(line) as { level?: string; event?: string; planId?: string })
      .filter((entry) => entry.event === 'plan.forecast_unavailable');
    expect(warnLogs).toHaveLength(2);
    expect(warnLogs.every((entry) => entry.level === 'warn' && entry.planId === saved.id)).toBe(
      true,
    );
  });

  it('enforces the daily per-account plan limit with 429 rate-limited', async () => {
    const { app, clock } = makeTestApp({ dailyPlanLimit: 2 });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    // First two new plans succeed (Idempotency-Key replay does not consume quota).
    const first = await startPlan(app, an.token, trip.id, { prompt: 'First' }, 'quota-k1');
    expect(first.status).toBe(201);

    const replay = await startPlan(app, an.token, trip.id, { prompt: 'First' }, 'quota-k1');
    expect(replay.status).toBe(200);

    const second = await startPlan(app, an.token, trip.id, { prompt: 'Second' });
    expect(second.status).toBe(201);

    // Third new plan on the same city day is rejected with 429 rate-limited.
    const third = await startPlan(app, an.token, trip.id, { prompt: 'Third' });
    expectProblem(third, 'rate-limited');

    // Advancing to the next city day resets the quota.
    clock.advance(24 * 60 * 60 * 1000);
    const nextDay = await startPlan(app, an.token, trip.id, { prompt: 'Next day' });
    expect(nextDay.status).toBe(201);
  });
});

describe('5.4 Manual mode', () => {
  const MANUAL_SCHEDULE = (memberId: string) => ({
    days: [
      {
        date: TRIP_BODY.startDate,
        stops: [
          {
            placeId: 'nha-hang-sang',
            arrive: '11:00',
            leave: '12:30',
            items: [{ memberId, itemId: 'nha-hang-sang-luxury' }],
          },
        ],
      },
    ],
  });

  it('starts an empty private draft without the agent, then edits and saves it through the validator', async () => {
    const agentCalls: string[] = [];
    const { app } = makeTestApp({
      planAgentFactory: (agent) => ({
        proposePlaces: (input) => {
          agentCalls.push('proposePlaces');
          return agent.proposePlaces(input);
        },
        buildSchedule: (input) => {
          agentCalls.push('buildSchedule');
          return agent.buildSchedule(input);
        },
      }),
    });
    const { an, binh, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const draft = expectPlan(
      await startPlan(app, an.token, trip.id, { mode: 'manual', prompt: 'My own day' }),
      201,
    );
    expect(draft).toMatchObject({
      status: 'draft',
      mode: 'manual',
      prompt: 'My own day',
      proposedPlaces: [],
      dayFrame: null,
      schedule: null,
      cost: null,
      savedAt: null,
    });
    expectProblem(await getPlan(app, binh.token, draft.id), 'plan-not-found');
    expectProblem(
      await confirmPlaces(app, an.token, draft.id, { pinnedPlaceIds: [], removedPlaceIds: [] }),
      'invalid-plan-state',
    );
    const empty = await savePlan(app, an.token, draft.id);
    expectProblem(empty, 'validation');
    expect(errorFields(empty)).toEqual(['schedule']);

    const edited = expectPlan(
      await editPlan(app, an.token, draft.id, { schedule: MANUAL_SCHEDULE(an.account.id) }),
    );
    expect(edited.cost?.totalVnd).toBe(80_000);
    expect(edited.status).toBe('draft');

    const saved = expectPlan(await savePlan(app, an.token, draft.id));
    expect(saved).toMatchObject({ status: 'saved', mode: 'manual', warnings: [] });
    expect(saved.cost?.totalVnd).toBe(80_000);
    expect(expectPlan(await getPlan(app, binh.token, draft.id))).toEqual(saved);
    expect(agentCalls).toEqual([]);
  });

  it('runs the same validator rules at Save as agent mode', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    expectMember(await putCap(app, an.token, group.id, an.account.id, { spendingCapVnd: 50_000 }));
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const draft = expectPlan(await startPlan(app, an.token, trip.id, { mode: 'manual' }), 201);

    const refused = expectProblem(
      await savePlan(app, an.token, draft.id, { schedule: MANUAL_SCHEDULE(an.account.id) }),
      'plan-invalid',
    );
    expect(refused.errors?.map(({ detail }) => detail.split(':')[0])).toEqual(['V4']);
    expect(expectPlan(await getPlan(app, an.token, draft.id)).status).toBe('draft');
  });

  it('does not count a manual plan against the daily limit', async () => {
    const { app } = makeTestApp({ dailyPlanLimit: 1 });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    expect((await startPlan(app, an.token, trip.id, { mode: 'manual' })).status).toBe(201);
    expect((await startPlan(app, an.token, trip.id, { mode: 'manual' })).status).toBe(201);
    expect((await startPlan(app, an.token, trip.id, {})).status).toBe(201);
    expectProblem(await startPlan(app, an.token, trip.id, {}), 'rate-limited');
  });

  it('defaults to agent mode, refuses an unknown mode, and keys idempotency on the mode', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const agentPlan = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    expect(agentPlan).toMatchObject({ status: 'proposed', mode: 'agent' });
    expect(expectPlan(await startPlan(app, an.token, trip.id, { mode: 'agent' }), 201).mode).toBe(
      'agent',
    );

    const wrong = await startPlan(app, an.token, trip.id, { mode: 'auto' });
    expectProblem(wrong, 'validation');
    expect(errorFields(wrong)).toEqual(['mode']);

    const first = expectPlan(
      await startPlan(app, an.token, trip.id, { mode: 'manual' }, 'manual-k1'),
      201,
    );
    const replay = expectPlan(
      await startPlan(app, an.token, trip.id, { mode: 'manual' }, 'manual-k1'),
    );
    expect(replay).toEqual(first);
    expectProblem(await startPlan(app, an.token, trip.id, {}, 'manual-k1'), 'invalid-plan-state');
  });
});

describe('5.8 Editing a saved schedule together', () => {
  const scheduleWith = (memberId: string, placeId: string, itemId: string) => ({
    days: [
      {
        date: TRIP_BODY.startDate,
        stops: [{ placeId, arrive: '08:00', leave: '09:00', items: [{ memberId, itemId }] }],
      },
    ],
  });

  async function savedPlan() {
    const made = makeTestApp();
    const { an, binh, chi, group } = await world(made.app);
    const trip = expectTrip(await createTrip(made.app, an.token, group.id, TRIP_BODY), 201);
    const draft = expectPlan(await startPlan(made.app, an.token, trip.id, { mode: 'manual' }), 201);
    const saved = expectPlan(
      await savePlan(made.app, an.token, draft.id, {
        schedule: scheduleWith(an.account.id, 'banh-mi-anh', 'banh-mi-anh-item'),
      }),
    );
    return { ...made, an, binh, chi, saved };
  }

  it('counts each write in revision, and a replayed Save adds nothing', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    expect(proposed).toMatchObject({ revision: 1, updatedBy: an.account.id });
    const draft = expectPlan(
      await confirmPlaces(app, an.token, proposed.id, { pinnedPlaceIds: [], removedPlaceIds: [] }),
    );
    expect(draft.revision).toBe(2);
    const schedule = scheduleWith(an.account.id, 'banh-mi-anh', 'banh-mi-anh-item');
    const edited = expectPlan(await editPlan(app, an.token, draft.id, { schedule, revision: 2 }));
    expect(edited.revision).toBe(3);
    const stale = await editPlan(app, an.token, draft.id, { schedule, revision: 2 });
    expectProblem(stale, 'edit-conflict');
    expect((stale.body as { currentPlan: unknown }).currentPlan).toEqual(edited);
    const saved = expectPlan(await savePlan(app, an.token, draft.id));
    expect(saved).toMatchObject({ status: 'saved', revision: 4 });
    expect(expectPlan(await savePlan(app, an.token, draft.id))).toEqual(saved);
  });

  it('lets two members edit the same saved schedule, and warns the second one instead of overwriting', async () => {
    const { app, an, binh, saved, stdout } = await savedPlan();
    const anChange = scheduleWith(an.account.id, 'banh-mi-anh', 'banh-mi-anh-item');
    anChange.days[0]?.stops[0]?.items.push({
      memberId: binh.account.id,
      itemId: 'banh-mi-anh-item',
    });
    const binhChange = scheduleWith(binh.account.id, 'banh-mi-anh', 'banh-mi-anh-item');

    const first = expectPlan(
      await editPlan(app, an.token, saved.id, { schedule: anChange, revision: saved.revision }),
    );
    expect(first).toMatchObject({
      status: 'saved',
      schedule: anChange,
      revision: saved.revision + 1,
      updatedBy: an.account.id,
      savedAt: saved.savedAt,
    });
    expect(first.cost?.totalVnd).toBe(80_000);

    const conflict = await editPlan(app, binh.token, saved.id, {
      schedule: binhChange,
      revision: saved.revision,
    });
    expectProblem(conflict, 'edit-conflict');
    expect((conflict.body as { currentPlan: unknown }).currentPlan).toEqual(first);
    expect(expectPlan(await getPlan(app, binh.token, saved.id))).toEqual(first);

    const second = expectPlan(
      await editPlan(app, binh.token, saved.id, { schedule: binhChange, revision: first.revision }),
    );
    expect(second).toMatchObject({
      schedule: binhChange,
      revision: first.revision + 1,
      updatedBy: binh.account.id,
    });
    expect(expectPlan(await getPlan(app, an.token, saved.id))).toEqual(second);

    const events = stdout.map((line) => JSON.parse(line) as { event: string; planId: string });
    const ofPlan = events.filter((line) => line.planId === saved.id).map((line) => line.event);
    expect(ofPlan.filter((event) => event.startsWith('plan.group_edited'))).toHaveLength(2);
    expect(ofPlan).toContain('plan.edit_conflict');
  });

  it('keeps one of two edits of the same revision that arrive at once, and refuses the other', async () => {
    const { app, an, binh, saved } = await savedPlan();
    const [a, b] = await Promise.all([
      editPlan(app, an.token, saved.id, {
        schedule: scheduleWith(an.account.id, 'ca-phe-den', 'ca-phe-den-item'),
        revision: saved.revision,
      }),
      editPlan(app, binh.token, saved.id, {
        schedule: scheduleWith(binh.account.id, 'banh-mi-anh', 'banh-mi-anh-item'),
        revision: saved.revision,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? a : b;
    const loser = a.status === 200 ? b : a;
    expectProblem(loser, 'edit-conflict');
    expect(expectPlan(await getPlan(app, an.token, saved.id))).toEqual(winner.body);
  });

  it('answers a stale revision with the conflict, also when the schedule breaks a rule', async () => {
    // The repository refuses an old revision too, but only after the validator. Without the check in
    // the route, this member reads about a rule and not about the change of the other member.
    const { app, an, binh, saved } = await savedPlan();
    const first = expectPlan(
      await editPlan(app, an.token, saved.id, {
        schedule: scheduleWith(an.account.id, 'banh-mi-anh', 'banh-mi-anh-item'),
        revision: saved.revision,
      }),
    );
    const broken = scheduleWith(binh.account.id, 'no-such-place', 'no-such-item');
    const edit = (revision: number) =>
      editPlan(app, binh.token, saved.id, { schedule: broken, revision });

    const conflict = await edit(saved.revision);
    expectProblem(conflict, 'edit-conflict');
    expect((conflict.body as { currentPlan: unknown }).currentPlan).toEqual(first);
    expectProblem(await edit(first.revision), 'plan-invalid');
  });

  it('runs V1-V5 on a group edit and refuses a stale, missing or wrong revision', async () => {
    const { app, an, binh, chi, saved } = await savedPlan();
    const overCap = {
      days: [
        {
          date: TRIP_BODY.startDate,
          stops: [
            {
              placeId: 'nha-hang-sang',
              arrive: '11:00',
              leave: '12:30',
              items: [{ memberId: an.account.id, itemId: 'nha-hang-sang-luxury' }],
            },
          ],
        },
      ],
    };
    expectMember(
      await putCap(app, an.token, saved.groupId, an.account.id, { spendingCapVnd: 50_000 }),
    );
    const refused = expectProblem(
      await editPlan(app, binh.token, saved.id, { schedule: overCap, revision: saved.revision }),
      'plan-invalid',
    );
    expect(refused.errors?.map(({ detail }) => detail.split(':')[0])).toEqual(['V4']);
    expect(expectPlan(await getPlan(app, an.token, saved.id))).toEqual(saved);

    const schedule = saved.schedule;
    expectProblem(await editPlan(app, binh.token, saved.id, { schedule }), 'invalid-plan-state');
    for (const revision of [0, 1.5, '2']) {
      const wrong = await editPlan(app, binh.token, saved.id, { schedule, revision });
      expectProblem(wrong, 'validation');
      expect(errorFields(wrong)).toEqual(['revision']);
    }
    expectProblem(
      await editPlan(app, chi.token, saved.id, { schedule, revision: saved.revision }),
      'plan-not-found',
    );
    expectProblem(
      await editPlan(app, undefined, saved.id, { schedule, revision: saved.revision }),
      'unauthenticated',
    );
  });
});

describe('Planning agent tools', () => {
  it('registers exactly the seven tools for reading data, calculating cost, and validating', () => {
    expect(PLAN_TOOL_DEFINITIONS.map(({ name }) => name).sort()).toEqual([
      'compute_cost',
      'get_menu',
      'get_profile',
      'get_travel_time',
      'get_weather',
      'search_places',
      'validate_plan',
    ]);
  });
});

describe('3 Model provider failures', () => {
  // The provider text is for the log only. The answer names the HTTP status and nothing else.
  const providerRefusal = (): ModelClientError =>
    new ModelClientError(
      'http_error',
      'OpenCode API returned HTTP 429: FreeUsageLimitError: Free usage limit reached.',
      429,
    );

  it('answers 503 model-unavailable and stores no plan when the model cannot propose places', async () => {
    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        proposePlaces: () => Promise.reject(providerRefusal()),
        buildSchedule: (input) => inner.buildSchedule(input),
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);

    const body = expectProblem(
      await startPlan(app, an.token, trip.id, { prompt: 'Food' }),
      'model-unavailable',
    );
    expect(body.detail).toContain('HTTP 429');
    expect(body.detail).not.toContain('Free usage');
    expect(expectPlanList(await listPlans(app, an.token, trip.id))).toEqual([]);
  });

  it('answers 503 model-unavailable and keeps the plan proposed when the model cannot build the schedule', async () => {
    let failuresLeft = 1;
    const { app } = makeTestApp({
      planAgentFactory: (inner) => ({
        proposePlaces: (input) => inner.proposePlaces(input),
        buildSchedule: (input) => {
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            return Promise.reject(providerRefusal());
          }
          return inner.buildSchedule(input);
        },
      }),
    });
    const { an, group } = await world(app);
    const trip = expectTrip(await createTrip(app, an.token, group.id, TRIP_BODY), 201);
    const proposed = expectPlan(await startPlan(app, an.token, trip.id, {}), 201);
    const confirmation = { pinnedPlaceIds: [proposed.proposedPlaces[0]?.placeId ?? ''] };

    expectProblem(
      await confirmPlaces(app, an.token, proposed.id, confirmation),
      'model-unavailable',
    );
    const unchanged = expectPlan(await getPlan(app, an.token, proposed.id));
    expect(unchanged.status).toBe('proposed');
    expect(unchanged.schedule).toBeNull();

    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, confirmation));
    expect(draft.status).toBe('draft');
  });
});

// Keep TypeScript happy about unused import if any.
export type { PlanAgent };
