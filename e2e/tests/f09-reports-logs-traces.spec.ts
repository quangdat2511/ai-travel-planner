import { startServer } from '../support/server.js';
import {
  done,
  expect,
  makeGroup,
  problemOf,
  savedPlan,
  signIn,
  startPlan,
  test,
  type Plan,
} from '../support/test.js';

// F9. Problem reports, run logs and traces. Rule R5.

test('a reported stop links to the log and the trace of the run that built it', async ({
  server,
  signUp,
  signInAs,
}) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  const proposed = await startPlan(an, group, server.rainyDate, 'agent');
  await server.setModel('rain-then-good');
  await done(an.call('POST', `/v1/plans/${proposed.id}/confirm-places`, {}));
  await done(an.call('POST', `/v1/plans/${proposed.id}/save`, {}));

  const note = `Đóng cửa sớm ${proposed.id}`;
  await an.page.goto('/plans');
  const stop = an.page.getByRole('article').first();
  await stop.getByRole('button', { name: 'Báo lỗi điểm dừng' }).click();
  await stop.getByLabel('Lý do').selectOption({ label: 'Đóng cửa' });
  await stop.getByLabel(/^Ghi chú/).fill(note);
  await stop.getByRole('button', { name: 'Gửi báo lỗi' }).click();
  await expect(an.page.getByRole('region', { name: 'Báo lỗi của lịch trình' })).toContainText(note);

  const { page } = await signInAs('admin');
  await page.goto('/ops?tab=reports');
  const row = page.getByRole('row').filter({ hasText: note });
  await expect(row).toContainText('Đóng cửa');

  // The log of the run: every line has the id of this run.
  await row.getByRole('button', { name: 'Log của lượt chạy' }).click();
  const runId = await page.getByLabel('Id của plan hoặc của lượt chạy').inputValue();
  const lines = page.locator('.ops-logs tbody tr');
  await expect(lines.first()).toBeVisible();
  const count = await lines.count();
  await expect(lines.filter({ hasText: runId })).toHaveCount(count);
  const html = (await page.locator('.ops-logs').innerText()).toLowerCase();
  expect(html).not.toContain(an.email);

  // The trace: each model call, each tool call, the repair round, and the validator run at Save.
  await page.getByRole('button', { name: 'Mở trace của plan' }).click();
  const run = (phase: string) =>
    page.locator('.ops-run').filter({ has: page.getByRole('heading', { name: phase }) });
  await expect(
    run('propose_places').getByRole('row').filter({ hasText: 'search_places' }),
  ).toHaveCount(1);
  const build = run('build_schedule');
  for (const tool of ['get_menu', 'get_travel_time', 'get_weather', 'compute_cost']) {
    await expect(build.getByRole('row').filter({ hasText: tool })).toHaveCount(1);
  }
  await expect(build.getByRole('row').filter({ hasText: 'repair 1' })).toContainText('V5');
  await expect(build.getByRole('row').filter({ hasText: '1000 token vào' })).not.toHaveCount(0);
  await expect(run('save').getByRole('row').filter({ hasText: 'validator' })).toContainText(
    '0 vi phạm',
  );
});

test('a member can report each of the four problems', async ({ server, signUp, signInAs }) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  const plan = await savedPlan(an, group, server.dryDate, [an.id]);
  const reasons = ['Đóng cửa', 'Sai giá', 'Quá xa', 'Không phù hợp'];
  await an.page.goto('/plans');
  const stop = an.page.getByRole('article').first();
  for (const reason of reasons) {
    await stop.getByRole('button', { name: 'Báo lỗi điểm dừng' }).click();
    await stop.getByLabel('Lý do').selectOption({ label: reason });
    await stop.getByLabel(/^Ghi chú/).fill(`${reason} ${plan.id}`);
    await stop.getByRole('button', { name: 'Gửi báo lỗi' }).click();
    await expect(an.page.getByText(`${reason} ${plan.id}`)).toBeVisible();
  }
  const { page } = await signInAs('admin');
  await page.goto('/ops?tab=reports');
  for (const reason of reasons) {
    const row = page.getByRole('row').filter({ hasText: `${reason} ${plan.id}` });
    await expect(row.getByRole('cell', { name: reason, exact: true })).toBeVisible();
  }
});

test('the ops pages and their API are for the admin only', async ({ signUp, visitor }) => {
  const an = await signUp('An');
  await an.page.goto('/ops');
  await expect(an.page.getByText('Chỉ tài khoản admin xem được trang vận hành.')).toBeVisible();
  for (const path of ['dashboard', 'runs', 'logs?id=x', 'alerts', 'reports', 'companion-reports']) {
    const byMember = await an.call('GET', `/v1/ops/${path}`);
    expect([path, byMember.status, problemOf(byMember)]).toEqual([path, 403, 'forbidden']);
    const byVisitor = await visitor.call('GET', `/v1/ops/${path}`);
    expect([path, byVisitor.status]).toEqual([path, 401]);
  }
});

test('the dashboard counts the runs, and the SLO alert fires and resolves', async ({ browser }) => {
  // The alert looks at every run of the last hour, so this test needs a server of its own.
  test.slow();
  const server = await startServer();
  const { page, call } = await signIn(browser, server, 'admin');
  try {
    const group = await done(call<{ id: string }>('POST', '/v1/groups', { name: 'Nhóm vận hành' }));
    const trip = await done(
      call<{ id: string }>('POST', `/v1/groups/${group.id}/trips`, {
        title: 'Vận hành',
        startDate: server.dryDate,
        endDate: server.dryDate,
      }),
    );
    const askAgent = () => call<Plan>('POST', `/v1/trips/${trip.id}/plans`, {});
    const alerts = async () => {
      await page.goto('/ops');
      await page.getByRole('tab', { name: 'SLO và cảnh báo' }).click();
      await expect(page.getByRole('heading', { name: 'SLO plan-latency-60s' })).toBeVisible();
    };

    // Two bad requests are too few for the alert. The third one fires it.
    await server.setModel('down');
    expect((await askAgent()).status).toBe(503);
    expect((await askAgent()).status).toBe(503);
    await alerts();
    await expect(page.getByText('Cảnh báo chưa kêu lần nào.')).toBeVisible();
    expect((await askAgent()).status).toBe(503);
    await alerts();
    await expect(page.getByRole('row').filter({ hasText: 'đang mở' })).toContainText('0 of 3');

    await page.getByRole('tab', { name: 'Bảng số liệu' }).click();
    const stat = (label: string) => page.locator('.ops-stat').filter({ hasText: label });
    await expect(stat('Lỗi và timeout của model')).toContainText('3 lỗi, 0 timeout');

    // 17 good requests of 20 are 85%, so the alert stays open.
    await server.setModel('good');
    const answers = await Promise.all(
      Array.from({ length: 17 }, () => askAgent().then((answer) => answer.status)),
    );
    expect(new Set(answers)).toEqual(new Set([201]));
    await page.reload();
    await expect(stat('SLO plan-latency-60s')).toContainText('17 / 20 request');
    await expect(stat('Tool call đúng cấu trúc')).toContainText('34 / 34 call');
    await alerts();
    await expect(page.getByRole('row').filter({ hasText: 'đang mở' })).toHaveCount(1);

    // 27 good requests of 30 are 90% again. One account can start 20 plans a day, so another one asks.
    const other = await signIn(browser, server, 'business');
    const otherGroup = await makeGroup(other, []);
    await Promise.all(
      Array.from({ length: 10 }, () => startPlan(other, otherGroup, server.dryDate, 'agent')),
    );
    await other.page.context().close();
    await alerts();
    await expect(page.getByRole('row').filter({ hasText: '0 of 3' })).toHaveCount(1);
    await expect(page.getByRole('row').filter({ hasText: 'đang mở' })).toHaveCount(0);
  } finally {
    await page.context().close();
    await server.stop();
  }
});
