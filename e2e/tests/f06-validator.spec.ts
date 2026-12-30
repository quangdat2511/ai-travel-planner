import { OUTDOOR_PLACE_ID } from '../server/fake-model.js';
import {
  askForPlaces,
  done,
  expect,
  makeGroup,
  newestPlan,
  problemOf,
  scheduleOf,
  startPlan,
  test,
  type Plan,
  type PlanSchedule,
} from '../support/test.js';

// F6. The validator in the backend. Rules V1 to V5 and H3.

type Stop = PlanSchedule['days'][number]['stops'][number];

const BROKEN: { rule: string; what: string; day: 'dryDate' | 'rainyDate'; stops: Stop[] }[] = [
  {
    rule: 'V1',
    what: 'an invented place',
    day: 'dryDate',
    stops: [{ placeId: 'p999', arrive: '09:00', leave: '10:00', items: [] }],
  },
  {
    rule: 'V2',
    what: 'a closed place',
    day: 'dryDate',
    // Bảo tàng Mỹ thuật closes at 17:00 or 18:00.
    stops: [{ placeId: 'p003', arrive: '21:00', leave: '22:00', items: [] }],
  },
  {
    rule: 'V3',
    what: 'a gap that is shorter than the ride',
    day: 'dryDate',
    // From Quận 3 to the tunnels of Củ Chi in 10 minutes.
    stops: [
      { placeId: 'p001', arrive: '09:00', leave: '10:00', items: [] },
      { placeId: 'p023', arrive: '10:10', leave: '11:10', items: [] },
    ],
  },
  {
    rule: 'V5',
    what: 'an outdoor stop in the rain',
    day: 'rainyDate',
    stops: [{ placeId: OUTDOOR_PLACE_ID, arrive: '14:00', leave: '15:00', items: [] }],
  },
];

for (const { rule, what, day, stops } of BROKEN) {
  test(`${rule}: Save refuses ${what}`, async ({ server, signUp }) => {
    const an = await signUp('An');
    const group = await makeGroup(an, []);
    const plan = await startPlan(an, group, server[day], 'manual');
    const answer = await an.call<{ errors: { detail: string }[] }>(
      'POST',
      `/v1/plans/${plan.id}/save`,
      { schedule: scheduleOf(server[day], stops) },
    );
    expect([answer.status, problemOf(answer)]).toEqual([422, 'plan-invalid']);
    // Only this rule is broken, and the answer names it.
    expect([...new Set(answer.body.errors.map((e) => e.detail.slice(0, 3)))]).toEqual([`${rule}:`]);
    const stored = await done(an.call<Plan>('GET', `/v1/plans/${plan.id}`));
    expect([stored.status, stored.savedAt]).toEqual(['draft', null]);
  });
}

test('V1: Save refuses an invented menu item', async ({ server, signUp }) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  const plan = await startPlan(an, group, server.dryDate, 'manual');
  const answer = await an.call('POST', `/v1/plans/${plan.id}/save`, {
    schedule: scheduleOf(server.dryDate, [
      {
        placeId: 'p001',
        arrive: '09:00',
        leave: '10:00',
        items: [{ memberId: an.id, itemId: 'p001-m99' }],
      },
    ]),
  });
  expect(answer.status).toBe(422);
  expect(JSON.stringify(answer.body)).toContain('"V1:');
});

test('V4: Save refuses a member over the lowest cap, and a group over its total', async ({
  server,
  signUp,
}) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const group = await makeGroup(an, [binh], { budgetVnd: 1_000_000, caps: [900_000, 100_000] });
  const plan = await startPlan(an, group, server.dryDate, 'manual');
  const save = (itemId: string, members: string[]) =>
    an.call('POST', `/v1/plans/${plan.id}/save`, {
      schedule: scheduleOf(server.dryDate, [
        {
          placeId: itemId.slice(0, 4),
          arrive: '09:30',
          leave: '10:30',
          items: members.map((memberId) => ({ memberId, itemId })),
        },
      ]),
    });

  // 150,000 dong is under the cap of An, and over the cap of Bình, the lowest one of the group.
  const overCap = await save('p011-m1', [an.id]);
  expect([overCap.status, problemOf(overCap)]).toEqual([422, 'plan-invalid']);
  expect(JSON.stringify(overCap.body)).toContain('"V4:');

  // Without the caps, two tickets of 750,000 dong are over the group total.
  for (const person of [an, binh]) {
    await done(
      person.call('PUT', `/v1/groups/${group.id}/members/${person.id}/spending-cap`, {
        spendingCapVnd: null,
      }),
    );
  }
  const overTotal = await save('p006-m1', [an.id, binh.id]);
  expect([overTotal.status, problemOf(overTotal)]).toEqual([422, 'plan-invalid']);
  expect(JSON.stringify(overTotal.body)).toContain('"V4:');
  // One ticket fits the total, so the limits are the only reason for the refusals.
  await done(save('p006-m1', [an.id]));
});

test('H3: Save checks the schedule again after the user changed it', async ({ server, signUp }) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  await askForPlaces(an, server.dryDate);
  const { page } = an;
  await page.getByRole('button', { name: 'Xác nhận địa điểm' }).click();
  const stop = page.getByRole('article').last();
  await stop.getByLabel(/^Giờ đi/).fill('23:30');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  const refusal = page.getByRole('alert').filter({ hasText: 'Lịch trình chưa hợp lệ' });
  await expect(refusal).toContainText('V2');
  expect((await newestPlan(an, group)).status).toBe('draft');
});
