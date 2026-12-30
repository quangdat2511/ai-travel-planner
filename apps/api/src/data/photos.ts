import type { PlaceRecord } from '../places/place.js';
import photoFile from './place-photos.json' with { type: 'json' };

// The photos of the places. The export in data/ has none. The later export of the product owners,
// travel-eval/data/places.json, lists photos, but many of them have no open licence. So the file
// place-photos.json holds, for each place, the first photo with an open licence, and a unit test
// compares it with that export. The browser loads a photo from Wikimedia Commons or Flickr.

interface OpenPhoto {
  url: string;
  author: string;
  license: string;
  pageUrl: string;
}

const PHOTOS: Readonly<Record<string, OpenPhoto | undefined>> = photoFile.places;
/** For each type, the place whose photo stands in for a place with no open photo. */
const ILLUSTRATIONS: Readonly<Record<string, string | undefined>> = photoFile.illustrations;

export function photoOf(placeId: string, type: string): PlaceRecord['photo'] {
  const own = PHOTOS[placeId];
  const photo = own ?? PHOTOS[ILLUSTRATIONS[type] ?? ''];
  if (photo === undefined) return null;
  return {
    url: photo.url,
    credit: `${photo.author}, ${photo.license}`,
    pageUrl: photo.pageUrl,
    illustration: own === undefined,
  };
}
