import { done, expect, makeGroup, test } from '../support/test.js';

// A reload keeps the group and the trip that the user picked (PA#6, B2: a reload keeps the data).

test('a reload keeps the picked group and trip, on both pages', async ({ server, signUp }) => {
  const an = await signUp('An');
  const { page, call } = an;
  await makeGroup(an, []); // the first group of the list
  const second = await done(call<{ id: string }>('POST', '/v1/groups', { name: 'Nhóm thứ hai' }));
  for (const title of ['Chuyến một', 'Chuyến hai']) {
    const dates = { startDate: server.dryDate, endDate: server.dryDate };
    await done(call('POST', `/v1/groups/${second.id}/trips`, { title, ...dates }));
  }

  await page.goto('/groups');
  await page.getByRole('button', { name: 'Nhóm thứ hai' }).click();
  const heading = page.getByRole('heading', { name: 'Nhóm thứ hai' });
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();

  // The planning page opens with the same group, also through the menu.
  await page.getByRole('navigation').getByRole('link', { name: 'Lập kế hoạch' }).click();
  const group = page.getByLabel('Nhóm', { exact: true });
  const trip = page.getByLabel('Chuyến đi', { exact: true });
  await expect(group.locator('option:checked')).toContainText('Nhóm thứ hai');
  await trip.selectOption({ label: `Chuyến hai (${server.dryDate} → ${server.dryDate})` });
  await page.reload();
  await expect(group.locator('option:checked')).toContainText('Nhóm thứ hai');
  await expect(trip.locator('option:checked')).toContainText('Chuyến hai');

  // Another group on the planning page is the picked group on the group page too.
  await group.selectOption({ label: 'Nhóm của An (1 thành viên)' });
  await page.reload();
  await expect(group.locator('option:checked')).toContainText('Nhóm của An');
  await page.goto('/groups');
  await expect(page.getByRole('heading', { name: 'Nhóm của An' })).toBeVisible();
});

test('a new account in the same window starts with its own group', async ({ signUp }) => {
  const an = await signUp('An');
  await makeGroup(an, []);
  await an.page.goto('/groups');
  await expect(an.page.getByRole('heading', { name: 'Nhóm của An' })).toBeVisible();
  await an.page.getByRole('button', { name: 'Đăng xuất' }).click();

  await done(
    an.call('POST', '/v1/auth/sign-up', {
      email: `${crypto.randomUUID()}@example.test`,
      password: 'a pass phrase for tests',
      displayName: 'Bình',
    }),
  );
  await done(an.call('POST', '/v1/groups', { name: 'Nhóm của Bình' }));
  await an.page.goto('/groups');
  await expect(an.page.getByRole('heading', { name: 'Nhóm của Bình' })).toBeVisible();
  await expect(an.page.getByText('Nhóm của An')).toHaveCount(0);
});
