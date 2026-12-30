import { done, expect, makeGroup, problemOf, startPlan, test } from '../support/test.js';

// F10. Posts and travel companions. Rule P3.

test('a member shares a moment, and another member likes it and comments', async ({ signUp }) => {
  const an = await signUp('An');
  const binh = await signUp('Bình');
  const text = `Hoàng hôn trên sông Sài Gòn ${an.id}`;
  await an.page.goto('/posts');
  await an.page.getByLabel('Nội dung').fill(text);
  await an.page.getByRole('button', { name: 'Đăng khoảnh khắc' }).click();
  const post = (person: typeof an) => person.page.getByRole('article').filter({ hasText: text });
  await expect(post(an)).toBeVisible();

  await binh.page.goto('/posts');
  await post(binh).getByRole('button', { name: 'Thích (0)' }).click();
  await expect(post(binh).getByRole('button', { name: 'Đã thích (1)' })).toBeVisible();
  await post(binh).getByRole('button', { name: 'Bình luận (0)' }).click();
  await post(binh).getByLabel('Viết bình luận').fill('Đẹp quá!');
  await post(binh).getByRole('button', { name: 'Gửi', exact: true }).click();
  await expect(post(binh)).toContainText('Đẹp quá!');

  await an.page.reload();
  await expect(post(an).getByRole('button', { name: 'Thích (1)' })).toBeVisible();
  await post(an).getByRole('button', { name: 'Bình luận (1)' }).click();
  await expect(post(an)).toContainText('Đẹp quá!');
});

test('P3: an ad is public only after an admin approves it, and never reaches the agent', async ({
  server,
  signUp,
  signInAs,
}) => {
  const an = await signUp('An');
  const business = await signInAs('business');
  const admin = await signInAs('admin');
  const text = `Giảm nửa giá cà phê ${an.id}`;
  await business.page.goto('/posts');
  await business.page.getByRole('radio', { name: /Quảng cáo doanh nghiệp/ }).check();
  await business.page.getByLabel('Nội dung').fill(text);
  await business.page.getByRole('button', { name: 'Gửi quảng cáo chờ duyệt' }).click();
  await expect(business.page.getByRole('status')).toBeVisible();

  const ad = (person: typeof an) => person.page.getByRole('article').filter({ hasText: text });
  const feed = await done(
    an.call<{ items: { id: string; content: string }[] }>('GET', '/v1/posts?limit=50'),
  );
  expect(feed.items.map((item) => item.content)).not.toContain(text);
  await an.page.goto('/posts');
  await expect(an.page.getByRole('tab', { name: 'Tất cả' })).toBeVisible();
  await expect(ad(an)).toHaveCount(0);

  await admin.page.goto('/posts');
  await admin.page.getByRole('tab', { name: 'Chờ duyệt' }).click();
  const waiting = await done(
    admin.call<{ items: { id: string; content: string }[] }>('GET', '/v1/posts?status=pending'),
  );
  const id = waiting.items.find((item) => item.content === text)?.id ?? '';
  for (const person of [an, business]) {
    const answer = await person.call('POST', `/v1/posts/${id}/approve`);
    expect([answer.status, problemOf(answer)]).toEqual([403, 'forbidden']);
  }
  await ad(admin).getByRole('button', { name: 'Duyệt bài' }).click();
  await expect(admin.page.getByRole('status')).toContainText('Đã duyệt bài quảng cáo');
  await an.page.reload();
  await expect(ad(an)).toContainText('Quảng cáo');

  // The approved ad is public now, and the agent still knows nothing about it.
  const group = await makeGroup(an, []);
  const plan = await startPlan(an, group, server.dryDate, 'agent');
  await done(an.call('POST', `/v1/plans/${plan.id}/confirm-places`, {}));
  const sent = await server.modelRequests();
  expect(sent.length).toBeGreaterThan(2);
  expect(sent.join('\n')).not.toContain('Giảm nửa giá');
});

test('P3: a rejected ad never becomes public, and the business reads the reason', async ({
  signUp,
  signInAs,
}) => {
  const an = await signUp('An');
  const business = await signInAs('business');
  const admin = await signInAs('admin');
  const content = `Quảng cáo sai sự thật ${an.id}`;
  await done(business.call('POST', '/v1/posts', { kind: 'ad', content }));

  await admin.page.goto('/posts');
  await admin.page.getByRole('tab', { name: 'Chờ duyệt' }).click();
  const waiting = admin.page.getByRole('article').filter({ hasText: content });
  await waiting.getByPlaceholder('Lý do từ chối (không bắt buộc)').fill('Giá không đúng');
  await waiting.getByRole('button', { name: 'Từ chối' }).click();
  await expect(admin.page.getByRole('status')).toContainText('Đã từ chối bài quảng cáo');

  const feed = await done(an.call<{ items: { content: string }[] }>('GET', '/v1/posts?limit=50'));
  expect(feed.items.map((item) => item.content)).not.toContain(content);
  await business.page.goto('/posts');
  await business.page.getByRole('tab', { name: 'Bài của tôi' }).click();
  await expect(business.page.getByRole('article').filter({ hasText: content })).toContainText(
    'Lý do từ chối: Giá không đúng',
  );
});

test('companions: only people who opted in, an AI score, block and report', async ({
  server,
  signUp,
  signInAs,
}) => {
  const an = await signUp('An tìm bạn');
  const binh = await signUp('Bình đồng hành');
  const chi = await signUp('Chi không tham gia');
  await done(binh.call('PUT', '/v1/me/interests', { interests: ['history', 'cafe'] }));
  await binh.page.goto('/companions');
  // The box follows the answer of the server, so it is not checked right after the click.
  await binh.page.getByLabel(/opt-in/).click();
  await expect(binh.page.getByLabel(/opt-in/)).toBeChecked();
  await expect(binh.page.getByLabel(/opt-in/)).toBeEnabled();

  await an.page.goto('/companions');
  const card = an.page.getByRole('listitem').filter({ hasText: binh.name });
  await expect(card).toContainText('87/100 (AI)');
  await expect(card).toContainText('Cả hai cùng thích khám phá thành phố.');
  await expect(an.page.getByText(chi.name)).toHaveCount(0);
  const sent = (await server.modelRequests()).join('\n');
  expect(sent).toContain('cafe');
  expect(sent).not.toContain(binh.name);

  await card.getByRole('button', { name: 'Báo cáo' }).click();
  await card.getByLabel('Lý do báo cáo').selectOption({ label: 'Hồ sơ giả mạo' });
  await card.getByLabel('Ghi chú (tùy chọn)').fill('Ảnh không phải người thật');
  await card.getByRole('button', { name: 'Gửi báo cáo' }).click();
  await expect(an.page.getByText('Đã gửi báo cáo người dùng.')).toBeVisible();
  const admin = await signInAs('admin');
  await admin.page.goto('/ops?tab=companion-reports');
  await expect(admin.page.getByRole('row').filter({ hasText: binh.id })).toContainText(
    'Hồ sơ giả mạo',
  );

  await card.getByRole('button', { name: 'Chặn' }).click();
  await expect(an.page.getByRole('button', { name: 'Bỏ chặn' })).toBeVisible();
  await an.page.reload();
  await expect(an.page.getByRole('heading', { name: 'Danh sách đã chặn (1)' })).toBeVisible();
  await expect(card.filter({ hasText: 'Điểm ghép' })).toHaveCount(0);
  // A block works in both directions: An opts in, and Bình still does not see An.
  await done(an.call('PUT', '/v1/companions/settings', { optIn: true }));
  const seen = await done(binh.call<{ items: { userId: string }[] }>('GET', '/v1/companions'));
  expect(seen.items.map((person) => person.userId)).not.toContain(an.id);
});
