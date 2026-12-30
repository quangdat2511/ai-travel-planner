import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildDataset,
  districtSlug,
  loadDataset,
  parseRawDataset,
  readInterval,
  type RawDataset,
} from '../../src/data/dataset.js';
import { isOpenAt } from '../../src/places/hours.js';
import { type PlaceRecord, placeStatus } from '../../src/places/place.js';

const DATA_DIR = fileURLToPath(new URL('../../../../data/', import.meta.url));

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8'));
}

/** A fresh, typed copy of the dataset files, which a test can change. */
function rawDataset(): RawDataset {
  return parseRawDataset({
    places: readJson('places.json'),
    menuItems: readJson('menu_items.json'),
    travelTimes: readJson('travel_time_matrix.json'),
  });
}

function first<T>(items: T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error('expected at least one item');
  return item;
}

function placeOf(places: readonly PlaceRecord[], id: string): PlaceRecord {
  const found = places.find((place) => place.id === id);
  if (found === undefined) throw new Error(`no place ${id}`);
  return found;
}

const at = (iso: string) => new Date(iso).getTime();

// SHA-256 of each file as the product owners published it (atp-data-export, checked 24 Nov 2026).
const PUBLISHED: [file: string, sha256: string][] = [
  ['README.md', 'cae5ae329e0ab99f6e5f46861bd0da2ec8e6ee68b4df20d362fa29da3fba1dd7'],
  ['menu_items.json', '39614f40b9ee016cd1ba3cf79878c4f6db7780c322bb644f7c0c4f0db355a26c'],
  ['places.json', 'b2ef9a68dfea5e76dc16f535cecaf60f80e956f94b5debb6eba4499e729c6730'],
  ['travel_time_matrix.json', '9a00dd2ccc3e06c3c570f0761e1c9503e12f9b0cb90346dfef3d80eb08be7a46'],
];

describe('data/', () => {
  it.each(PUBLISHED)('holds %s byte for byte as published', (file, sha256) => {
    const hash = createHash('sha256')
      .update(readFileSync(join(DATA_DIR, file)))
      .digest('hex');
    expect(hash).toBe(sha256);
  });
});

describe('loadDataset', () => {
  it('loads 150 checked places, 602 menu items and a travel time for every pair', async () => {
    const dataset = await loadDataset(DATA_DIR);
    expect(dataset.places).toHaveLength(150);
    expect(dataset.places.every((place) => placeStatus(place) === 'checked')).toBe(true);
    const menuCount = dataset.places.reduce(
      (sum, place) => sum + dataset.menuOf(place.id).length,
      0,
    );
    expect(menuCount).toBe(602);
    const missing = dataset.places.flatMap((from) =>
      dataset.places.filter((to) => dataset.travelTime(from.id, to.id) === null),
    );
    expect(missing).toEqual([]);
  });

  it('stops with the name of the file when a file is missing', async () => {
    await expect(loadDataset(join(DATA_DIR, 'no-such-folder'))).rejects.toThrow(/places\.json/);
  });
});

describe('readInterval', () => {
  it.each([
    ['07:30', '17:30', '17:30'],
    ['00:00', '24:00', '24:00'],
    ['17:00', '26:00', '02:00'],
    ['17:30', '25:30', '01:30'],
    ['14:00', '24:30', '00:30'],
  ])('reads %s to %s with the close time %s', (open, close, expected) => {
    expect(readInterval(open, close)).toEqual({ open, close: expected });
  });

  it.each([
    ['17:00', '17:00'],
    ['18:00', '17:00'],
    ['17:00', '41:01'],
    ['24:00', '25:00'],
    ['7:30', '17:30'],
    ['07:60', '17:30'],
  ])('refuses %s to %s', (open, close) => {
    expect(() => readInterval(open, close)).toThrow();
  });
});

describe('districtSlug', () => {
  it.each([
    ['Quận 1', 'quan-1'],
    ['Quận 10', 'quan-10'],
    ['Bình Thạnh', 'binh-thanh'],
    ['Gò Vấp', 'go-vap'],
    ['Củ Chi', 'cu-chi'],
    ['Thủ Đức', 'thu-duc'],
    ['Thủ Đức (Quận 2)', 'thu-duc-quan-2'],
    ['Thủ Đức (Quận 9)', 'thu-duc-quan-9'],
  ])('writes %s as %s', (name, slug) => {
    expect(districtSlug(name)).toBe(slug);
  });
});

describe('buildDataset: places', () => {
  it('maps the fields of p001 to a place of the contract', () => {
    const p001 = placeOf(buildDataset(rawDataset()).places, 'p001');
    expect(p001).toMatchObject({
      id: 'p001',
      name: 'Bảo tàng Chứng tích Chiến tranh',
      nameEn: 'War Remnants Museum',
      type: 'museum',
      typeName: 'Bảo tàng',
      district: 'quan-3',
      districtName: 'Quận 3',
      location: { lat: 10.7795, lng: 106.692, precision: 'poi' },
      setting: 'indoor',
      priceLevel: 2,
      ticketPriceVnd: 60000,
      typicalDurationMin: 120,
      photo: {
        url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/47/War_Remnants_Museum%2C_HCMC%2C_front.JPG/960px-War_Remnants_Museum%2C_HCMC%2C_front.JPG',
        credit: 'Prenn, CC BY-SA 3.0',
        pageUrl: 'https://commons.wikimedia.org/wiki/File:War_Remnants_Museum,_HCMC,_front.JPG',
        illustration: false,
      },
      checkedOn: '2026-11-24',
    });
    expect(p001.sources.length).toBeGreaterThan(0);
  });

  it('reads the hours of p002: a lunch break, and closed on Monday', () => {
    const hours = placeOf(buildDataset(rawDataset()).places, 'p002').openingHours;
    if (hours === null) throw new Error('p002 has hours');
    expect(isOpenAt(hours, at('2026-11-28T10:00:00+07:00'))).toBe(true);
    expect(isOpenAt(hours, at('2026-11-28T11:30:00+07:00'))).toBe(false);
    expect(isOpenAt(hours, at('2026-11-28T12:59:00+07:00'))).toBe(false);
    expect(isOpenAt(hours, at('2026-11-28T13:00:00+07:00'))).toBe(true);
    expect(isOpenAt(hours, at('2026-11-30T10:00:00+07:00'))).toBe(false);
  });

  it('keeps p099 open until 02:00 on the next day', () => {
    const hours = placeOf(buildDataset(rawDataset()).places, 'p099').openingHours;
    if (hours === null) throw new Error('p099 has hours');
    expect(hours.sat).toEqual([{ open: '14:00', close: '02:00' }]);
    expect(isOpenAt(hours, at('2026-11-29T01:59:00+07:00'))).toBe(true);
    expect(isOpenAt(hours, at('2026-11-29T02:00:00+07:00'))).toBe(false);
    expect(isOpenAt(hours, at('2026-11-29T13:59:00+07:00'))).toBe(false);
  });

  it('marks a place without opening hours as incomplete', () => {
    const raw = rawDataset();
    first(raw.places).opening_hours = null;
    const p001 = placeOf(buildDataset(raw).places, 'p001');
    expect(p001.openingHours).toBeNull();
    expect(placeStatus(p001)).toBe('incomplete');
  });

  it('marks a place without menu items as incomplete', () => {
    const raw = rawDataset();
    raw.menuItems = raw.menuItems.filter((item) => item.place_id !== 'p001');
    const dataset = buildDataset(raw);
    expect(dataset.menuOf('p001')).toEqual([]);
    expect(placeStatus(placeOf(dataset.places, 'p001'))).toBe('incomplete');
  });

  it('refuses a duplicate place id', () => {
    const raw = rawDataset();
    raw.places.push(first(raw.places));
    expect(() => buildDataset(raw)).toThrow(/duplicate place id p001/i);
  });

  it('refuses a district that the contract does not list', () => {
    const raw = rawDataset();
    first(raw.places).district = 'Quận 2';
    expect(() => buildDataset(raw)).toThrow(/district/i);
  });

  it('refuses a type name that differs from the contract', () => {
    const raw = rawDataset();
    first(raw.places).category_vi = 'Museum';
    expect(() => buildDataset(raw)).toThrow(/category_vi/);
  });

  it('refuses intervals of one day that overlap', () => {
    const raw = rawDataset();
    const hours = first(raw.places).opening_hours;
    if (hours === null) throw new Error('p001 has hours');
    hours.mon = [
      ['08:00', '12:00'],
      ['11:00', '14:00'],
    ];
    expect(() => buildDataset(raw)).toThrow(/p001/);
  });
});

describe('buildDataset: menu items', () => {
  it('lists the menu of a place in dataset order, with prices in integer dong', () => {
    expect(buildDataset(rawDataset()).menuOf('p002')).toEqual([
      {
        itemId: 'p002-m1',
        placeId: 'p002',
        name: 'Vé tham quan (người lớn)',
        kind: 'ticket',
        priceVnd: 60000,
      },
      {
        itemId: 'p002-m2',
        placeId: 'p002',
        name: 'Vé giảm 50% (người từ 60 tuổi, đối tượng chính sách)',
        kind: 'ticket',
        priceVnd: 30000,
      },
      {
        itemId: 'p002-m3',
        placeId: 'p002',
        name: 'Vé trẻ em 6–16 tuổi, học sinh, sinh viên (miễn phí)',
        kind: 'ticket',
        priceVnd: 0,
      },
    ]);
  });

  it('refuses a menu item of a place that does not exist', () => {
    const raw = rawDataset();
    raw.menuItems.push({ ...first(raw.menuItems), item_id: 'p999-m1', place_id: 'p999' });
    expect(() => buildDataset(raw)).toThrow(/p999/);
  });

  it('refuses a duplicate menu item id', () => {
    const raw = rawDataset();
    raw.menuItems.push(first(raw.menuItems));
    expect(() => buildDataset(raw)).toThrow(/duplicate menu item id p001-m1/i);
  });

  it('refuses a price that is not an integer number of dong', () => {
    const raw = rawDataset();
    raw.menuItems[0] = { ...first(raw.menuItems), price_vnd: 1500.5 };
    expect(() => parseRawDataset(raw)).toThrow();
  });
});

describe('buildDataset: travel times', () => {
  it('looks up a travel time by place_ids, not by position', () => {
    const original = buildDataset(rawDataset());
    const raw = rawDataset();
    const reverse = <T>(rows: T[]): T[] => [...rows].reverse();
    raw.travelTimes.place_ids = reverse(raw.travelTimes.place_ids);
    raw.travelTimes.minutes = reverse(raw.travelTimes.minutes).map(reverse);
    raw.travelTimes.distance_m = reverse(raw.travelTimes.distance_m).map(reverse);
    const reversed = buildDataset(raw);
    for (const [from, to] of [
      ['p001', 'p002'],
      ['p002', 'p001'],
      ['p010', 'p140'],
      ['p150', 'p003'],
    ] as const) {
      expect(reversed.travelTime(from, to)).toEqual(original.travelTime(from, to));
    }
  });

  it('gives 0 m and 3 minutes between two places in one building', () => {
    const dataset = buildDataset(rawDataset());
    expect(dataset.travelTime('p021', 'p069')).toEqual({ minutes: 3, distanceM: 0 });
  });

  it('gives null for a place that does not exist', () => {
    expect(buildDataset(rawDataset()).travelTime('p001', 'p999')).toBeNull();
  });

  it('refuses travel times that leave out a place', () => {
    const raw = rawDataset();
    raw.travelTimes.place_ids = raw.travelTimes.place_ids.map((id) =>
      id === 'p150' ? 'p151' : id,
    );
    expect(() => buildDataset(raw)).toThrow(/travel/i);
  });

  it('refuses a matrix that is not square', () => {
    const raw = rawDataset();
    raw.travelTimes.minutes = raw.travelTimes.minutes.slice(1);
    expect(() => buildDataset(raw)).toThrow(/travel/i);
  });
});
