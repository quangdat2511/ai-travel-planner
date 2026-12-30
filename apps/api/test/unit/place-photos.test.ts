import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadDataset } from '../../src/data/dataset.js';
import photoFile from '../../src/data/place-photos.json' with { type: 'json' };
import type { PlaceRecord } from '../../src/places/place.js';
import { DATA_DIR } from '../support/plan-fixtures.js';

// The photos of the places (docs/contract/get-places.md, `photo`). The product owners list them in
// travel-eval/data/places.json, and many of them are not free: "chưa rõ, không public", or used with
// a permission that is not ours. This repository and the deploy are public.

interface PublishedPlace {
  id: string;
  images: { author: string; license: string; page: string }[];
}

const OPEN_LICENSE = /^(CC0|CC BY|Public domain)/;
let places: readonly PlaceRecord[];
let published: Map<string, PublishedPlace>;

beforeAll(async () => {
  places = (await loadDataset(DATA_DIR)).places;
  const file = fileURLToPath(new URL('../../../../travel-eval/data/places.json', import.meta.url));
  const rows = JSON.parse(await readFile(file, 'utf8')) as PublishedPlace[];
  published = new Map(rows.map((row) => [row.id, row]));
});

describe('place photos', () => {
  it('keeps the author, the licence and the page of the published list, with an open licence', () => {
    const entries = Object.entries(photoFile.places);
    expect(entries.length).toBe(93);
    for (const [placeId, photo] of entries) {
      const source = published.get(placeId)?.images.find((image) => image.page === photo.pageUrl);
      expect([placeId, source?.author, source?.license]).toEqual([
        placeId,
        photo.author,
        photo.license,
      ]);
      expect([placeId, photo.license]).toEqual([placeId, expect.stringMatching(OPEN_LICENSE)]);
    }
  });

  it('loads the images only from Wikimedia Commons and Flickr', () => {
    const hosts = Object.values(photoFile.places).map((photo) => new URL(photo.url).host);
    // Commons serves a photo that is narrower than 960 pixels from upload.wikimedia.org.
    expect([...new Set(hosts)].sort()).toEqual([
      'live.staticflickr.com',
      'thumb.wikimedia.org',
      'upload.wikimedia.org',
    ]);
  });

  it('gives every place a photo, and says which ones are illustrations', () => {
    expect(places.filter((place) => place.photo === null).map((place) => place.id)).toEqual([]);
    const own = new Set(Object.keys(photoFile.places));
    for (const place of places) {
      expect([place.id, place.photo?.illustration]).toEqual([place.id, !own.has(place.id)]);
    }
  });

  it('takes an illustration from a place of the same type', () => {
    const byPage = new Map(
      places.filter((p) => p.photo?.illustration === false).map((p) => [p.photo?.pageUrl, p.type]),
    );
    const illustrated = places.filter((place) => place.photo?.illustration === true);
    expect(illustrated.length).toBe(57);
    for (const place of illustrated) {
      expect([place.id, byPage.get(place.photo?.pageUrl)]).toEqual([place.id, place.type]);
    }
  });
});
