import { expect, makeGroup, problemOf, test } from '../support/test.js';

// F3. Groups and caps. Rule P1.

test('a second account joins by the invite link, and each member sets an own cap', async ({
  signUp,
}) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  await an.page.goto('/groups');
  await an.page.getByLabel('Tên nhóm').fill('Cuối tuần Sài Gòn');
  await an.page.getByLabel('Ngân sách tổng của nhóm (VND, tùy chọn)').fill('3000000');
  await an.page.getByRole('button', { name: 'Tạo nhóm', exact: true }).click();
  await expect(an.page.getByRole('heading', { name: 'Cuối tuần Sài Gòn' })).toBeVisible();
  await an.page.getByRole('button', { name: 'Tạo link mời' }).click();
  const link = await an.page.getByLabel('Link mời tham gia nhóm').inputValue();

  await binh.page.goto(link);
  await binh.page.getByRole('button', { name: 'Tham gia nhóm' }).click();
  await expect(binh.page.getByRole('heading', { name: 'Cuối tuần Sài Gòn' })).toBeVisible();
  await binh.page.getByLabel('Mức trần của bạn (VND)').fill('500000');
  await binh.page.getByRole('button', { name: 'Lưu mức trần' }).click();
  await expect(binh.page.getByText('Đã cập nhật mức trần.')).toBeVisible();

  await an.page.reload();
  await an.page.getByLabel('Mức trần của bạn (VND)').fill('900000');
  await an.page.getByRole('button', { name: 'Lưu mức trần' }).click();
  await expect(an.page.getByText('Đã cập nhật mức trần.')).toBeVisible();
  await an.page.reload();
  const row = (name: string) => an.page.getByRole('listitem').filter({ hasText: name });
  await expect(row('Bình')).toContainText(/500\.000\s₫/);
  await expect(row('Chủ nhóm')).toContainText(/900\.000\s₫/);
  await expect(an.page.getByText('Ngân sách tổng:')).toContainText(/3\.000\.000\s₫/);
  // The screen offers one cap form: the own one.
  await expect(an.page.getByRole('button', { name: 'Lưu mức trần' })).toHaveCount(1);
});

test('P1: the API refuses a change of the cap of another member', async ({ signUp }) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const chi = await signUp('Chi');
  const group = await makeGroup(an, [binh], { caps: [900_000, 500_000] });
  const cap = `/v1/groups/${group.id}/members/${binh.id}/spending-cap`;

  // An owns the group, and still cannot set the cap of Bình.
  const byOwner = await an.call('PUT', cap, { spendingCapVnd: 5_000_000 });
  expect([byOwner.status, problemOf(byOwner)]).toEqual([403, 'forbidden']);
  const byOutsider = await chi.call('PUT', cap, { spendingCapVnd: 5_000_000 });
  expect([byOutsider.status, problemOf(byOutsider)]).toEqual([404, 'group-not-found']);

  const stored = await binh.call<{ members: { userId: string; spendingCapVnd: number }[] }>(
    'GET',
    `/v1/groups/${group.id}`,
  );
  expect(stored.body.members.find((m) => m.userId === binh.id)?.spendingCapVnd).toBe(500_000);
});
