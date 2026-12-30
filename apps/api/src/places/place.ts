import { z } from 'zod';
import {
  DISTRICTS,
  ID_PATTERN,
  INTERESTS,
  PLACE_TYPES,
  PRECISIONS,
  SETTINGS,
  SOURCE_COVERS,
} from './catalog.js';

// A place as the backend stores it. The dataset loader (src/data/dataset.ts) checks every
// place against this schema after it maps the fields of the dataset.

const openTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM from 00:00 to 23:59');
const closeTime = z
  .string()
  .regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'must be HH:MM from 00:00 to 24:00');

export const intervalSchema = z.object({ open: openTime, close: closeTime });
export type Interval = z.infer<typeof intervalSchema>;

const dayHours = z.array(intervalSchema).max(4);

export const weeklyHoursSchema = z.object({
  mon: dayHours,
  tue: dayHours,
  wed: dayHours,
  thu: dayHours,
  fri: dayHours,
  sat: dayHours,
  sun: dayHours,
});
export type WeeklyHours = z.infer<typeof weeklyHoursSchema>;

const text = (max: number) => z.string().min(1).max(max);

export const placeRecordSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  name: text(120),
  nameEn: text(120).nullable(),
  type: z.enum(PLACE_TYPES),
  typeName: text(120),
  district: z.enum(DISTRICTS),
  districtName: text(120),
  address: text(200),
  location: z.object({
    lat: z.number().min(10.3).max(11.2),
    lng: z.number().min(106.3).max(107.1),
    precision: z.enum(PRECISIONS),
  }),
  description: text(500),
  setting: z.enum(SETTINGS),
  priceLevel: z.int().min(1).max(4),
  ticketPriceVnd: z.int().min(0),
  typicalDurationMin: z.int().min(1).max(1440),
  openingHours: weeklyHoursSchema.nullable(),
  openingHoursNote: text(500).nullable(),
  interests: z.array(z.enum(INTERESTS)).refine((list) => new Set(list).size === list.length, {
    message: 'must not repeat an interest',
  }),
  menuItemCount: z.int().min(0),
  photo: z
    .object({
      url: z.url({ protocol: /^https$/ }),
      credit: z.string().min(1),
      pageUrl: z.url({ protocol: /^https$/ }),
      /** The photo shows another place of the same type (docs/contract/get-places.md). */
      illustration: z.boolean(),
    })
    .nullable(),
  sources: z
    .array(
      z.object({
        url: z.url(),
        covers: z
          .array(z.enum(SOURCE_COVERS))
          .min(1)
          .refine((list) => new Set(list).size === list.length, {
            message: 'must not repeat a value',
          }),
      }),
    )
    .min(1),
  checkedOn: z.iso.date(),
});
export type PlaceRecord = z.infer<typeof placeRecordSchema>;

export type PlaceStatus = 'checked' | 'incomplete';

// A place can be a stop in a schedule only with opening hours and a menu (brief, section 6).
// The ticket is a menu item too, so a place with no menu item has no known price.
export function placeStatus(place: PlaceRecord): PlaceStatus {
  return place.openingHours !== null && place.menuItemCount > 0 ? 'checked' : 'incomplete';
}
