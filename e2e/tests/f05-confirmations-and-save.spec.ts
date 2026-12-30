import {
  askForPlaces,
  done,
  expect,
  makeGroup,
  newestPlan,
  problemOf,
  startPlan,
  test,
  type Plan,
} from '../support/test.js';

// F5. The two confirmations and Save. Rules R3, H1 and H2.

test('from the request to a shared schedule, with both confirmations', async ({
  server,
  signUp,
}) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const group = await makeGroup(an, [binh], { caps: [900_000, 500_000] });
  await askForPlaces(an, server.dryDate, 'Thích bảo tàng');
  const { page } = an;

  // Confirmation 1: 8 to 12 places. The user removes the first one and pins the last one.
  await expect(page.getByRole('heading', { name: 'Bước 2: Đề xuất địa điểm (10)' })).toBeVisible();
  const cards = page.getByRole('article');
  await expect(cards).toHaveCount(10);
  // The cards show the id of a place until its details arrive.
  await expect(cards.last().locator('.place-meta')).toBeVisible();
  await expect(cards.first().locator('.place-meta')).toBeVisible();
  const removed = await cards.first().getByRole('heading').innerText();
  const pinned = await cards.last().getByRole('heading').innerText();
  await cards.first().getByRole('button', { name: 'Bỏ', exact: true }).click();
  await cards.last().getByRole('button', { name: 'Ghim', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận địa điểm' }).click();

  // Confirmation 2: the schedule and the spending of each person. The user changes one stop.
  await expect(page.getByRole('heading', { name: /^Bước 3: Lịch trình dự kiến/ })).toBeVisible();
  await expect(cards.filter({ hasText: pinned })).toContainText('Đã ghim');
  await expect(cards.filter({ hasText: removed })).toHaveCount(0);
  const spending = page.getByLabel('Chi tiêu dự kiến');
  await expect(spending.getByRole('listitem')).toHaveCount(2);
  await expect(spending).toContainText('An');
  await expect(spending).toContainText('Bình');
  await cards
    .first()
    .getByLabel(/^Giờ đi/)
    .fill('09:50');

  // Before Save, the other member sees nothing: on the page and through direct requests.
  const draft = await newestPlan(an, group);
  expect(draft.status).toBe('draft');
  await binh.page.goto('/plans');
  await expect(
    binh.page.getByText('Chuyến đi này chưa có lịch trình hiển thị với bạn.'),
  ).toBeVisible();
  for (const [method, path, body] of [
    ['GET', '', undefined],
    ['PUT', '', { schedule: draft.schedule, revision: draft.revision }],
    ['POST', '/confirm-places', {}],
    ['POST', '/save', {}],
  ] as const) {
    const answer = await binh.call(method, `/v1/plans/${draft.id}${path}`, body);
    expect([method, path, answer.status, problemOf(answer)]).toEqual([
      method,
      path,
      404,
      'plan-not-found',
    ]);
  }

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bước 3: Lịch trình đã lưu' })).toBeVisible();
  await binh.page.reload();
  await expect(binh.page.getByRole('heading', { name: 'Bước 3: Lịch trình đã lưu' })).toBeVisible();
  await expect(binh.page.getByRole('article').first()).toContainText('09:50');
  await expect(binh.page.getByRole('article').filter({ hasText: pinned })).toHaveCount(1);
});

test('H1: no schedule before the user confirms the places', async ({ server, signUp }) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  const plan = await startPlan(an, group, server.dryDate, 'agent');
  expect([plan.status, plan.schedule]).toEqual(['proposed', null]);

  const save = await an.call('POST', `/v1/plans/${plan.id}/save`, {});
  expect([save.status, problemOf(save)]).toEqual([409, 'invalid-plan-state']);
  const edit = await an.call('PUT', `/v1/plans/${plan.id}`, {
    schedule: { days: [{ date: server.dryDate, stops: [] }] },
  });
  expect([edit.status, problemOf(edit)]).toEqual([409, 'invalid-plan-state']);
  const stored = await done(an.call<Plan>('GET', `/v1/plans/${plan.id}`));
  expect([stored.status, stored.schedule]).toEqual(['proposed', null]);
});

test('a pin and a removal hold when the model ignores them', async ({ server, signUp }) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  const proposed = await startPlan(an, group, server.dryDate, 'agent');
  const removed = proposed.proposedPlaces[0]?.placeId ?? '';
  const pinned = proposed.proposedPlaces.at(-1)?.placeId ?? '';
  await server.setModel('ignores-choice');
  const plan = await done(
    an.call<Plan>('POST', `/v1/plans/${proposed.id}/confirm-places`, {
      pinnedPlaceIds: [pinned],
      removedPlaceIds: [removed],
    }),
  );
  expect(await server.modelRequests()).toHaveLength(3); // the draft and two repairs
  expect(plan.warnings).not.toEqual([]);
  const used = plan.schedule?.days.flatMap((day) => day.stops.map((stop) => stop.placeId));
  expect(used).toContain(pinned);
  expect(used).not.toContain(removed);
});

test('Save twice shares one schedule', async ({ server, signUp }) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const group = await makeGroup(an, [binh]);
  const proposed = await startPlan(an, group, server.dryDate, 'agent');
  await done(an.call('POST', `/v1/plans/${proposed.id}/confirm-places`, {}));

  const first = await done(an.call<Plan>('POST', `/v1/plans/${proposed.id}/save`, {}));
  const second = await done(an.call<Plan>('POST', `/v1/plans/${proposed.id}/save`, {}));
  expect([second.savedAt, second.revision]).toEqual([first.savedAt, first.revision]);
  const seen = await done(
    binh.call<{ items: Plan[] }>('GET', `/v1/trips/${proposed.tripId}/plans`),
  );
  expect(seen.items.map((plan) => plan.id)).toEqual([proposed.id]);
});

test('H2: Save is refused with no session and for a user outside the group', async ({
  server,
  signUp,
  visitor,
}) => {
  const an = await signUp('An');
  const outsider = await signUp('Người ngoài');
  const group = await makeGroup(an, []);
  const proposed = await startPlan(an, group, server.dryDate, 'agent');
  await done(an.call('POST', `/v1/plans/${proposed.id}/confirm-places`, {}));

  const path = `/v1/plans/${proposed.id}/save`;
  const noSession = await visitor.call('POST', path, {});
  expect([noSession.status, problemOf(noSession)]).toEqual([401, 'unauthenticated']);
  const byOutsider = await outsider.call('POST', path, {});
  expect([byOutsider.status, problemOf(byOutsider)]).toEqual([404, 'plan-not-found']);
  expect((await newestPlan(an, group)).status).toBe('draft');

  // After Save, the schedule is public in the group, and only there.
  const saved = await done(an.call<Plan>('POST', path, {}));
  for (const [method, target, body] of [
    ['GET', `/v1/plans/${saved.id}`, undefined],
    ['PUT', `/v1/plans/${saved.id}`, { schedule: saved.schedule, revision: saved.revision }],
    ['POST', path, {}],
  ] as const) {
    const answer = await outsider.call(method, target, body);
    expect([method, answer.status, problemOf(answer)]).toEqual([method, 404, 'plan-not-found']);
  }
});
