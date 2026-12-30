import { expect, problemOf, test } from '../support/test.js';

// F2. Accounts, profile and your places. Rule P2.

test('a visitor signs up, sets interests, signs out and signs in again', async ({
  visitor: { page },
}) => {
  const email = `${crypto.randomUUID()}@example.test`;
  const password = 'four calm river stones';
  await page.goto('/account');
  await page.getByRole('tab', { name: 'Đăng ký' }).click();
  await page.getByLabel('Tên hiển thị').fill('Linh');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  await expect(page.getByRole('link', { name: 'Hồ sơ (Linh)' })).toBeVisible();

  await page.getByLabel('Lịch sử').check();
  await page.getByLabel('Cà phê').check();
  await page.getByRole('button', { name: 'Lưu sở thích' }).click();
  await expect(page.getByText('Đã lưu sở thích thành công.')).toBeVisible();

  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toBeVisible();
  await page.goto('/account');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill('not the pass phrase');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();

  await expect(page.getByLabel('Lịch sử')).toBeChecked();
  await expect(page.getByLabel('Cà phê')).toBeChecked();
  await expect(page.getByLabel('Mua sắm')).not.toBeChecked();
});

test('P2: a review needs a check-in, and the place moves from want-to-go to the map', async ({
  signUp,
}) => {
  const { page, call } = await signUp('An');
  await page.goto('/places/p001');
  await page.getByRole('button', { name: '+ Thêm vào muốn đi' }).click();
  await expect(page.getByRole('button', { name: '✓ Đã lưu muốn đi' })).toBeVisible();

  // Without a check-in: the screen shows the refusal of the server, and nothing is stored.
  const review = page.getByRole('region', { name: 'Đánh giá từ người đã check-in' });
  await review.getByRole('radio', { name: '4 sao' }).click();
  await review.getByLabel('Nhận xét').fill('Rất đáng xem.');
  await review.getByRole('button', { name: 'Gửi đánh giá' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  const refused = await call('POST', '/v1/places/p001/reviews', { rating: 4, comment: null });
  expect([refused.status, problemOf(refused)]).toEqual([403, 'check-in-required']);
  await page.reload();
  await expect(review).toContainText('Chưa có đánh giá nào.');

  await page.goto('/my-places');
  await expect(page.getByRole('heading', { name: 'Danh sách muốn đi (1)' })).toBeVisible();
  await page.getByRole('button', { name: 'Check-in ngay' }).click();
  const map = page.getByRole('region', { name: /Bản đồ ghim/ });
  await expect(map.getByRole('button', { name: /Bảo tàng Chứng tích Chiến tranh/ })).toBeVisible();

  await page.goto('/places/p001');
  await review.getByRole('radio', { name: '4 sao' }).click();
  await review.getByLabel('Nhận xét').fill('Rất đáng xem.');
  await review.getByRole('button', { name: 'Gửi đánh giá' }).click();
  await expect(review.getByText('Đã lưu đánh giá của bạn.')).toBeVisible();
  await page.reload();
  await expect(review).toContainText('Điểm trung bình: 4 / 5 (1 đánh giá)');
  await expect(review).toContainText('Rất đáng xem.');
});
