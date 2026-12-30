import {
  done,
  expect,
  makeGroup,
  savedPlan,
  test,
  type Person,
  type Plan,
} from '../support/test.js';

// F8. Editing a schedule together. Rule H3 (an edit is checked again).

const MUSEUM = 'Bảo tàng Chứng tích Chiến tranh';
const POST = 'Bưu điện Trung tâm Sài Gòn';

async function openEditor({ page }: Person): Promise<void> {
  await page.goto('/plans');
  await page.getByRole('button', { name: 'Sửa lịch trình cùng nhóm' }).click();
  // The labels show the id of a place until its details arrive.
  await expect(page.getByLabel(`Giờ đi ${POST} #2`)).toBeVisible();
}

const save = ({ page }: Person) =>
  page.getByRole('button', { name: 'Lưu thay đổi cho nhóm' }).click();

test('two members edit at once: the second one gets a warning, and both changes stay', async ({
  server,
  signUp,
}) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const group = await makeGroup(an, [binh]);
  const plan = await savedPlan(an, group, server.dryDate, [an.id, binh.id]);
  await openEditor(an);
  await openEditor(binh);

  await an.page.getByLabel(`Giờ đi ${MUSEUM} #1`).fill('09:45');
  await save(an);
  await expect(an.page.getByText('sửa lần cuối bởi An')).toBeVisible();
  await binh.page.getByLabel(`Giờ đi ${POST} #2`).fill('12:30');
  await save(binh);

  const warning = binh.page.getByRole('alert').filter({ hasText: 'An đã sửa' });
  await expect(warning).toContainText('Thay đổi của bạn chưa được lưu');
  await expect(warning).toContainText(`${MUSEUM} 09:00–09:45`);
  const times = async () => {
    const stored = await done(an.call<Plan>('GET', `/v1/plans/${plan.id}`));
    return stored.schedule?.days[0]?.stops.map((stop) => stop.leave);
  };
  expect(await times()).toEqual(['09:45', '12:00']);

  // Bình looks at the version of An, and makes the change again on top of it.
  await binh.page.getByRole('button', { name: 'Xem bản mới của nhóm' }).click();
  await binh.page.getByRole('button', { name: 'Sửa lịch trình cùng nhóm' }).click();
  await expect(binh.page.getByLabel(`Giờ đi ${MUSEUM} #1`)).toHaveValue('09:45');
  await binh.page.getByLabel(`Giờ đi ${POST} #2`).fill('12:30');
  await save(binh);
  await expect(binh.page.getByText('sửa lần cuối bởi Bình')).toBeVisible();
  expect(await times()).toEqual(['09:45', '12:30']);
  await an.page.reload();
  await expect(an.page.getByText('12:30')).toBeVisible();
});

test('after the warning, a member can send the own version again', async ({ server, signUp }) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const group = await makeGroup(an, [binh]);
  const plan = await savedPlan(an, group, server.dryDate, [an.id, binh.id]);
  await openEditor(binh);
  const stops = plan.schedule?.days[0]?.stops ?? [];
  await done(
    an.call('PUT', `/v1/plans/${plan.id}`, {
      schedule: {
        days: [
          {
            date: server.dryDate,
            stops: stops.map((s, i) => (i === 0 ? { ...s, leave: '09:45' } : s)),
          },
        ],
      },
      revision: plan.revision,
    }),
  );
  await binh.page.getByLabel(`Giờ đi ${POST} #2`).fill('12:30');
  await save(binh);
  await binh.page.getByRole('button', { name: 'Lưu lại thay đổi của tôi lên bản mới' }).click();
  await expect(binh.page.getByText('sửa lần cuối bởi Bình')).toBeVisible();
  const stored = await done(an.call<Plan>('GET', `/v1/plans/${plan.id}`));
  expect(stored.revision).toBe(plan.revision + 2);
  expect(stored.schedule?.days[0]?.stops.map((stop) => stop.leave)).toEqual(['10:00', '12:30']);
});

test('H3: an edit of a saved schedule that breaks a rule changes nothing', async ({
  server,
  signUp,
}) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const group = await makeGroup(an, [binh]);
  const plan = await savedPlan(an, group, server.dryDate, [an.id, binh.id]);
  await openEditor(binh);
  await binh.page.getByLabel(`Giờ đi ${MUSEUM} #1`).fill('10:58');
  await save(binh);
  await expect(
    binh.page.getByRole('alert').filter({ hasText: 'Lịch trình chưa hợp lệ' }),
  ).toContainText('V3');
  const stored = await done(an.call<Plan>('GET', `/v1/plans/${plan.id}`));
  expect([stored.revision, stored.schedule]).toEqual([plan.revision, plan.schedule]);
});
