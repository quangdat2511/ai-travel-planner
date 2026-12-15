import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { ModelPlanAgent } from '../../src/plans/agent.js';
import { FakeModelClient } from '../../src/plans/model-client.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { makeTestApp } from '../support/app.js';
import { expectProblem } from '../support/contract.js';
import { PLACES } from '../support/fixtures.js';
import { world } from '../support/groups-contract.js';
import {
  confirmPlaces,
  createTrip,
  expectPlan,
  expectTrip,
  getPlan,
  savePlan,
  startPlan,
} from '../support/plans-contract.js';

async function startTripWithFakeSchedule() {
  const modelClient = new FakeModelClient([
    () => ({ content: JSON.stringify({ schedule: { ...schedule, totalVnd: 1 } }) }),
  ]);
  const agent = new ModelPlanAgent({
    modelClient,
    toolDeps: {
      accounts: new InMemoryAccountRepository(),
      groups: new InMemoryGroupRepository(),
      userPlaces: new InMemoryUserPlaceRepository(),
      places: new InMemoryPlaceRepository(PLACES),
      menuOf: () => [],
    },
  });
  const { app } = makeTestApp({
    planAgentFactory: (fallback) => ({
      proposePlaces: (input) => fallback.proposePlaces(input),
      buildSchedule: (input) => agent.buildSchedule(input),
    }),
  });
  const { an, group } = await world(app);
  const trip = expectTrip(
    await createTrip(app, an.token, group.id, {
      title: 'Weekend breakfast',
      startDate: '2026-12-12',
      endDate: '2026-12-13',
    }),
    201,
  );
  const schedule = {
    days: [
      {
        date: trip.startDate,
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
  const proposed = expectPlan(
    await startPlan(app, an.token, trip.id, { prompt: 'Breakfast' }),
    201,
  );
  return { app, an, proposed, schedule, modelClient };
}

describe('planning HTTP guardrails with a fake model', () => {
  it('returns catalog prices in the draft even when the model claims a different total', async () => {
    const { app, an, proposed, schedule, modelClient } = await startTripWithFakeSchedule();
    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));

    expect(modelClient.calls).toHaveLength(1);
    expect(draft.schedule).toEqual(schedule);
    expect(draft.warnings).toEqual([]);
    expect(draft.cost).toMatchObject({
      totalVnd: 40_000,
      stops: [{ placeId: 'banh-mi-anh', totalVnd: 40_000 }],
    });
    expect(draft.cost?.perMember).toContainEqual({ memberId: an.account.id, totalVnd: 40_000 });
  });

  it('requires place confirmation before building or accepting a schedule at Save', async () => {
    const { app, an, proposed, schedule, modelClient } = await startTripWithFakeSchedule();
    expect(proposed.schedule).toBeNull();
    expect(modelClient.calls).toHaveLength(0);

    expectProblem(await savePlan(app, an.token, proposed.id, { schedule }), 'invalid-plan-state');
    expect(expectPlan(await getPlan(app, an.token, proposed.id))).toEqual(proposed);

    const draft = expectPlan(await confirmPlaces(app, an.token, proposed.id, {}));
    expect(modelClient.calls).toHaveLength(1);
    expect(draft.status).toBe('draft');
    expect(draft.schedule).toEqual(schedule);
  });
});
