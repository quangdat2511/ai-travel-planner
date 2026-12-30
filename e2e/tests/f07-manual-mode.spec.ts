import type { Page } from '@playwright/test';
import { expect, makeGroup, newestPlan, test } from '../support/test.js';

// F7. Manual mode, with the same data and the same validator (V1 to V5).

async function addStop(page: Page, name: string, arrive: string, leave: string): Promise<void> {
  await page.getByLabel('Tìm địa điểm theo tên').fill(name);
  await page.getByRole('button', { name: 'Tìm', exact: true }).click();
  await expect(page.getByLabel('Địa điểm', { exact: true })).toContainText(name);
  await page.getByLabel('Giờ đến của điểm dừng mới').fill(arrive);
  await page.getByLabel('Giờ đi của điểm dừng mới').fill(leave);
  await page.getByRole('button', { name: 'Thêm vào lịch trình' }).click();
}

test('a member picks places and items, drags the stops and saves', async ({ server, signUp }) => {
  const an = await signUp('An');
  const group = await makeGroup(an, []);
  const { page } = an;
  // Both days must be on the screen for the drag from one day to the other.
  await page.setViewportSize({ width: 1280, height: 2400 });
  const endDate = new Date(Date.parse(server.dryDate) + 86_400_000).toISOString().slice(0, 10);
  await page.goto('/plans');
  await page.getByLabel('Tự lập lịch trình (thủ công)').check();
  await page.getByLabel('Ngày bắt đầu').fill(server.dryDate);
  await page.getByLabel('Ngày kết thúc').fill(endDate);
  await page.getByRole('button', { name: 'Tạo bản nháp tự lập' }).click();

  const museum = 'Bảo tàng Chứng tích Chiến tranh';
  const palace = 'Dinh Độc Lập';
  const post = 'Bưu điện Trung tâm Sài Gòn';
  await addStop(page, museum, '09:00', '10:00');
  await addStop(page, palace, '11:00', '12:00');
  await addStop(page, post, '14:00', '15:00');
  const day = (index: number) => page.locator(`[data-day-index="${String(index)}"]`);
  const names = (index: number) => day(index).getByRole('heading', { level: 4 });
  await expect(names(0)).toHaveText([`#1 · ${museum}`, `#2 · ${palace}`, `#3 · ${post}`]);

  // Drag a stop inside the day, then drag another one to the empty second day.
  // The user grabs the handle: a drag cannot start on a select or an input of the card.
  const handle = (index: number) =>
    day(0).getByTitle('Kéo để đổi thứ tự hoặc chuyển ngày').nth(index);
  await handle(1).dragTo(day(0).getByRole('article').nth(0));
  await expect(names(0)).toHaveText([`#1 · ${palace}`, `#2 · ${museum}`, `#3 · ${post}`]);
  await handle(2).dragTo(day(1).getByText('Không có điểm dừng'));
  await expect(names(0)).toHaveText([`#1 · ${palace}`, `#2 · ${museum}`]);
  await expect(names(1)).toHaveText([`#1 · ${post}`]);

  await page.getByLabel(`Chọn món tại ${palace}`).selectOption('p013-m2');
  await day(0).getByRole('article').first().getByRole('button', { name: 'Thêm món' }).click();
  await page.getByRole('button', { name: 'Cập nhật bản nháp' }).click();
  await expect(page.getByLabel('Chi tiêu dự kiến')).toContainText(/Tổng cả nhóm: 40\.000\s₫/);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bước 3: Lịch trình đã lưu' })).toBeVisible();

  await page.reload();
  await expect(names(0)).toHaveText([`#1 · ${palace}`, `#2 · ${museum}`]);
  const plan = await newestPlan(an, group);
  expect([plan.mode, plan.status, plan.cost?.totalVnd]).toEqual(['manual', 'saved', 40_000]);
  expect(plan.schedule?.days.map((d) => d.stops.map((s) => `${s.placeId} ${s.arrive}`))).toEqual([
    ['p013 09:00', 'p001 11:00'],
    [expect.stringMatching(/^p014 /)],
  ]);
  // No model takes part in manual mode.
  expect(await server.modelRequests()).toEqual([]);
});

test('manual mode uses the same validator as the agent', async ({ server, signUp }) => {
  const an = await signUp('An');
  await makeGroup(an, []);
  const { page } = an;
  await page.goto('/plans');
  await page.getByLabel('Tự lập lịch trình (thủ công)').check();
  await page.getByLabel('Ngày bắt đầu').fill(server.dryDate);
  await page.getByLabel('Ngày kết thúc').fill(server.dryDate);
  await page.getByRole('button', { name: 'Tạo bản nháp tự lập' }).click();
  await addStop(page, 'Dinh Độc Lập', '22:00', '23:00');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const refusal = page.getByRole('alert').filter({ hasText: 'Lịch trình chưa hợp lệ' });
  await expect(refusal).toContainText('V2');
  await expect(refusal).toContainText('Dinh Độc Lập');
});
