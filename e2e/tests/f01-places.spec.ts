import { INCOMPLETE_PLACE_ID } from '../server/fake-model.js';
import { done, expect, test } from '../support/test.js';

// F1. Places: search and detail. Rule P4.

test('search filters by type, district and price level', async ({ visitor: { page } }) => {
  await page.goto('/search');
  await page.getByLabel('Loại địa điểm').selectOption({ label: 'Bảo tàng' });
  await page.getByLabel('Quận / Thành phố').selectOption({ label: 'Quận 1' });
  await page.getByLabel('Mức giá').selectOption('2');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Bảo tàng Mỹ thuật Thành phố' })).toBeVisible();
  // Bảo tàng Chứng tích Chiến tranh is in Quận 3. Bảo tàng Phở has price level 4.
  await expect(page.getByRole('heading', { name: 'Bảo tàng Chứng tích' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Bảo tàng Phở' })).toHaveCount(0);
  const cards = page.getByRole('article');
  const count = await cards.count();
  await expect(cards.filter({ hasText: 'Bảo tàng' }).filter({ hasText: 'Quận 1' })).toHaveCount(
    count,
  );
  await expect(cards.filter({ hasText: 'Mức giá 2' })).toHaveCount(count);
});

test('search by opening time knows the weekday and the midday break', async ({
  visitor: { page },
}) => {
  // Bảo tàng Lịch sử opens 08:00-11:30 and 13:00-17:00, and closes on Monday.
  const place = page.getByRole('heading', { name: 'Bảo tàng Lịch sử Thành phố Hồ Chí Minh' });
  const search = async (date: string, time: string) => {
    await page.getByLabel('Ngày', { exact: true }).fill(date);
    await page.getByLabel('Giờ (UTC+7)').fill(time);
    const answer = page.waitForResponse((response) => response.url().includes('/v1/places?'));
    await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
    await answer;
  };
  await page.goto('/search');
  await page.getByLabel('Từ khóa').fill('Bảo tàng Lịch sử');
  await page.getByLabel('Giờ mở cửa').selectOption('custom');

  await search('2027-01-09', '10:00'); // Saturday
  await expect(place).toBeVisible();
  await search('2027-01-09', '12:30');
  await expect(place).toHaveCount(0);
  await search('2027-01-09', '14:00');
  await expect(place).toBeVisible();
  await search('2027-01-11', '10:00'); // Monday
  await expect(place).toHaveCount(0);
});

test('the detail page shows the description, the map, the menu with prices and the credits', async ({
  visitor: { page },
}) => {
  await page.goto('/search');
  await page.getByLabel('Từ khóa').fill('Dinh Độc Lập');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await page
    .getByRole('link', { name: /Xem chi tiết/ })
    .first()
    .click();

  await expect(page).toHaveURL(/\/places\/p013$/);
  await expect(page.getByRole('heading', { name: 'Dinh Độc Lập', level: 1 })).toBeVisible();
  // The search page stays in the document behind the detail page.
  const detail = page.getByRole('region', { name: 'Dinh Độc Lập' });
  await expect(detail.getByText(/^Di tích lịch sử quốc gia đặc biệt/)).toBeVisible();
  const menu = page.getByRole('region', { name: 'Thực đơn & Giá vé' });
  await expect(menu.getByRole('row')).toHaveCount(5); // the header and four tickets
  await expect(menu).toContainText(/80\.000\s₫/);
  await expect(page.getByTitle('Bản đồ Dinh Độc Lập')).toHaveAttribute('src', /openstreetmap\.org/);
  const credits = page.getByRole('contentinfo');
  for (const name of ['OpenStreetMap', 'Wikimedia Commons', 'Open-Meteo']) {
    await expect(credits.getByRole('link', { name })).toBeVisible();
  }
});

test('the detail page shows a photo with its credit, and labels an illustration', async ({
  visitor: { page },
}) => {
  // The photos are on Wikimedia Commons. The tests stay offline, so a picture of one pixel answers.
  const pixel = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await page.route(/wikimedia\.org\/.*\.jpe?g$/i, (route) =>
    route.fulfill({ contentType: 'image/gif', body: Buffer.from(pixel, 'base64') }),
  );
  const note = page.getByText('Ảnh minh họa một nơi cùng loại, không phải địa điểm này.');
  const isLoaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;

  await page.goto('/places/p013');
  const photo = page.getByRole('img', { name: 'Dinh Độc Lập' });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate(isLoaded)).toBe(true);
  await expect(page.getByRole('link', { name: /CC/ })).toHaveAttribute(
    'href',
    /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/,
  );
  await expect(note).toHaveCount(0);

  // Cơm tấm Ba Ghiền has no photo with an open licence.
  await page.goto('/places/p094');
  const illustration = page.getByRole('img', { name: /^Ảnh minh họa: / });
  await expect(illustration).toBeVisible();
  await expect.poll(() => illustration.evaluate(isLoaded)).toBe(true);
  await expect(note).toBeVisible();
});

test('P4: a place with no opening hours never becomes a candidate of the agent', async ({
  server,
  signUp,
}) => {
  const an = await signUp('An');
  const group = await done(an.call<{ id: string }>('POST', '/v1/groups', { name: 'Nhóm P4' }));
  const trip = await done(
    an.call<{ id: string }>('POST', `/v1/groups/${group.id}/trips`, {
      title: 'P4',
      startDate: server.dryDate,
      endDate: server.dryDate,
    }),
  );
  await server.setModel('proposes-incomplete');
  const plan = await done(
    an.call<{ proposedPlaces: { placeId: string }[] }>('POST', `/v1/trips/${trip.id}/plans`, {}),
  );

  expect(plan.proposedPlaces).toHaveLength(10);
  expect(plan.proposedPlaces.map((place) => place.placeId)).not.toContain(INCOMPLETE_PLACE_ID);
  // The model proposed the place itself. No tool result told the model about it.
  const sent = await server.modelRequests();
  expect(sent.length).toBeGreaterThan(1);
  expect(sent.join('\n')).not.toContain(INCOMPLETE_PLACE_ID);
});
