// docs/contract/get-places.md on the shared dataset in data/: sections 3, 4.5 and 4.7.
// The other contract tests use a small fictional world. These run the API on the real places.
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../../src/data/dataset.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { getPlaces, makeTestApp } from '../support/app.js';
import { DISTRICTS, TYPES, expectPage, ids, type PlaceBody } from '../support/contract.js';

const DATA_DIR = fileURLToPath(new URL('../../../../data/', import.meta.url));
const dataset = await loadDataset(DATA_DIR);

function datasetApp(): Express {
  return makeTestApp({ placeRepository: new InMemoryPlaceRepository(dataset.places) }).app;
}

/** Every page of a walk, through nextCursor. */
async function walk(app: Express, query: string): Promise<PlaceBody[]> {
  const items: PlaceBody[] = [];
  let cursor: string | null = null;
  do {
    const next: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const page = expectPage(await getPlaces(app, `${query}${next}`));
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

async function openIds(app: Express, query: string, instant: string): Promise<string[]> {
  const items = await walk(app, `${query}&openAt=${encodeURIComponent(instant)}&limit=50`);
  return items.map((item) => item.id);
}

describe('the shared dataset (3)', () => {
  it('lists the 150 places, p001 to p150, each in the shape of section 3', async () => {
    const items = await walk(datasetApp(), 'limit=50');
    const expected = Array.from({ length: 150 }, (_, i) => `p${String(i + 1).padStart(3, '0')}`);
    expect(items.map((item) => item.id).sort()).toEqual(expected);
    expect(items.every((item) => item.status === 'checked')).toBe(true);
  });

  it('uses every value of the type list and of the district list, and no other', async () => {
    const items = await walk(datasetApp(), 'limit=50');
    expect(new Set(items.map((item) => item.type))).toEqual(new Set(TYPES));
    expect(new Set(items.map((item) => item.district))).toEqual(new Set(DISTRICTS));
  });

  it('filters by the district slugs of the dataset', async () => {
    const app = datasetApp();
    expect(await walk(app, 'district=quan-3&limit=50')).toHaveLength(22);
    const thuDuc2 = await walk(app, 'district=thu-duc-quan-2&limit=50');
    expect(thuDuc2.map((item) => item.districtName)).toEqual([
      'Thủ Đức (Quận 2)',
      'Thủ Đức (Quận 2)',
    ]);
  });

  it('writes a close time after 24:00 as the time on the next day', async () => {
    const page = expectPage(await getPlaces(datasetApp(), 'q=vinh%20khanh%20food'));
    expect(ids(page)).toEqual(['p099']);
    expect(page.items[0]?.openingHours?.sat).toEqual([{ open: '14:00', close: '02:00' }]);
  });

  it('finds a place by its English name', async () => {
    const page = expectPage(await getPlaces(datasetApp(), 'q=war%20remnants'));
    expect(ids(page)).toEqual(['p001']);
  });
});

describe('openAt on the shared dataset (4.5)', () => {
  it('keeps p099 open after midnight from the day before, until 02:00', async () => {
    const app = datasetApp();
    // Sunday 29 Nov 2026. The Saturday interval of p099 is 14:00 to 26:00 in the dataset.
    expect(await openIds(app, 'type=street_food', '2026-11-29T01:59:00+07:00')).toContain('p099');
    expect(await openIds(app, 'type=street_food', '2026-11-29T02:00:00+07:00')).not.toContain(
      'p099',
    );
  });

  it('closes p002 for its lunch break and on Mondays', async () => {
    const app = datasetApp();
    const museums = 'type=museum&district=quan-1';
    expect(await openIds(app, museums, '2026-11-28T10:00:00+07:00')).toContain('p002');
    expect(await openIds(app, museums, '2026-11-28T11:30:00+07:00')).not.toContain('p002');
    expect(await openIds(app, museums, '2026-11-28T12:59:00+07:00')).not.toContain('p002');
    expect(await openIds(app, museums, '2026-11-28T13:00:00+07:00')).toContain('p002');
    expect(await openIds(app, museums, '2026-11-30T10:00:00+07:00')).not.toContain('p002');
  });
});

describe('the example of section 4.7', () => {
  it('answers it as the contract shows', async () => {
    const res = await getPlaces(datasetApp(), 'q=vinh%20khanh&openAt=2026-11-29T01:30:00%2B07:00');
    const page = expectPage(res);
    expect(ids(page)).toEqual(['p099']);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toMatchObject({
      name: 'Phố ẩm thực Vĩnh Khánh',
      type: 'street_food',
      status: 'checked',
    });
    expect(page.items[0]).not.toHaveProperty('me');
    expect(res.headers['cache-control']).toBe('public, max-age=60');
  });
});
