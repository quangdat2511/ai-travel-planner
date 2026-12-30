import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  DISTRICT_NAMES,
  DISTRICTS,
  PLACE_TYPES,
  PRECISIONS,
  SETTINGS,
  TYPE_NAMES,
  type Weekday,
} from '../places/catalog.js';
import {
  type Interval,
  type PlaceRecord,
  placeRecordSchema,
  type WeeklyHours,
} from '../places/place.js';
import { foldText } from '../places/text.js';
import { photoOf } from './photos.js';

// The shared dataset of the product owners, in data/ (see data/README.md). The API and the
// agent's tools (search_places, get_menu, get_travel_time, compute_cost) read it here, so the
// files are read once and in one way. The server loads it at start and stops on any error.

export const PLACES_FILE = 'places.json';
export const MENU_FILE = 'menu_items.json';
export const TRAVEL_FILE = 'travel_time_matrix.json';

/** data/README.md: the product owners checked every place on 24 Nov 2026. */
export const CHECKED_ON = '2026-11-24';

export class DatasetError extends Error {
  override readonly name = 'DatasetError';
}

// The rows as the files write them. Names and value lists are checked after the mapping,
// with the place id in the message.
const clock = z.string();
const rawDay = z.array(z.tuple([clock, clock]));

export const rawPlaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  name_en: z.string().nullable(),
  category: z.string(),
  category_vi: z.string(),
  district: z.string(),
  address: z.string(),
  lat: z.number(),
  lon: z.number(),
  coord_precision: z.enum(PRECISIONS),
  description: z.string(),
  indoor_outdoor: z.enum(SETTINGS),
  ticket_price_vnd: z.int().min(0),
  price_level: z.int().min(1).max(4),
  typical_duration_min: z.int().min(1),
  opening_hours: z
    .object({
      mon: rawDay,
      tue: rawDay,
      wed: rawDay,
      thu: rawDay,
      fri: rawDay,
      sat: rawDay,
      sun: rawDay,
    })
    .nullable(),
  opening_hours_note: z.string().nullable(),
  interests: z.array(z.string()),
  sources: z.array(z.object({ url: z.string(), covers: z.array(z.string()) })),
});
export type RawPlace = z.infer<typeof rawPlaceSchema>;

export const MENU_ITEM_KINDS = ['ticket', 'food', 'drink', 'service'] as const;
export type MenuItemKind = (typeof MENU_ITEM_KINDS)[number];

export const rawMenuItemSchema = z.object({
  item_id: z.string().min(1),
  place_id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(MENU_ITEM_KINDS),
  price_vnd: z.int().min(0),
});
export type RawMenuItem = z.infer<typeof rawMenuItemSchema>;

export const rawTravelTimesSchema = z.object({
  place_ids: z.array(z.string()),
  minutes: z.array(z.array(z.int().min(0))),
  distance_m: z.array(z.array(z.int().min(0))),
});
export type RawTravelTimes = z.infer<typeof rawTravelTimesSchema>;

export interface RawDataset {
  places: RawPlace[];
  menuItems: RawMenuItem[];
  travelTimes: RawTravelTimes;
}

export interface MenuItem {
  itemId: string;
  placeId: string;
  name: string;
  kind: MenuItemKind;
  /** Integer dong. The ticket of a place is one of its menu items. */
  priceVnd: number;
}

export interface TravelTime {
  /** Motorbike time in whole minutes, 3 minutes of parking included. */
  minutes: number;
  /** Road distance in metres. Two places in one building are 0 m apart. */
  distanceM: number;
}

export interface Dataset {
  readonly places: readonly PlaceRecord[];
  /** The menu of a place, in dataset order. An unknown place has no items. */
  readonly menuOf: (placeId: string) => readonly MenuItem[];
  /** From one place to another. A trip and its return can differ. Null for an unknown place. */
  readonly travelTime: (fromPlaceId: string, toPlaceId: string) => TravelTime | null;
}

/** Reads the three files of the dataset in `dir`. Throws a DatasetError on any problem. */
export async function loadDataset(dir: string): Promise<Dataset> {
  const places = await readJson(dir, PLACES_FILE);
  const menuItems = await readJson(dir, MENU_FILE);
  const travelTimes = await readJson(dir, TRAVEL_FILE);
  return buildDataset(parseRawDataset({ places, menuItems, travelTimes }));
}

async function readJson(dir: string, file: string): Promise<unknown> {
  try {
    const value: unknown = JSON.parse(await readFile(join(dir, file), 'utf8'));
    return value;
  } catch (error) {
    throw new DatasetError(`${file}: cannot read it in ${dir}: ${messageOf(error)}`);
  }
}

/** Checks the shape of each file and returns typed rows. */
export function parseRawDataset(json: {
  places: unknown;
  menuItems: unknown;
  travelTimes: unknown;
}): RawDataset {
  return {
    places: parseFile(PLACES_FILE, z.array(rawPlaceSchema), json.places),
    menuItems: parseFile(MENU_FILE, z.array(rawMenuItemSchema), json.menuItems),
    travelTimes: parseFile(TRAVEL_FILE, rawTravelTimesSchema, json.travelTimes),
  };
}

function parseFile<T>(file: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  throw new DatasetError(`${file}: ${issues.join('; ')}`);
}

/** Maps the rows to the places of the contract, and checks how the files fit together. */
export function buildDataset(raw: RawDataset): Dataset {
  const placeIds = new Set(raw.places.map((place) => place.id));

  const menus = new Map<string, MenuItem[]>();
  const itemIds = new Set<string>();
  for (const item of raw.menuItems) {
    if (itemIds.has(item.item_id)) {
      throw new DatasetError(`${MENU_FILE}: duplicate menu item id ${item.item_id}`);
    }
    itemIds.add(item.item_id);
    if (!placeIds.has(item.place_id)) {
      throw new DatasetError(
        `${MENU_FILE}: item ${item.item_id} names place ${item.place_id}, which ${PLACES_FILE} does not have`,
      );
    }
    const menu = menus.get(item.place_id) ?? [];
    menu.push({
      itemId: item.item_id,
      placeId: item.place_id,
      name: item.name,
      kind: item.kind,
      priceVnd: item.price_vnd,
    });
    menus.set(item.place_id, menu);
  }

  const seen = new Set<string>();
  const places = raw.places.map((row) => {
    if (seen.has(row.id)) throw new DatasetError(`${PLACES_FILE}: duplicate place id ${row.id}`);
    seen.add(row.id);
    return toPlace(row, menus.get(row.id)?.length ?? 0);
  });

  const travelTime = travelTimeLookup(raw.travelTimes, [...seen]);
  return {
    places,
    menuOf: (placeId) => menus.get(placeId) ?? [],
    travelTime,
  };
}

function toPlace(row: RawPlace, menuItemCount: number): PlaceRecord {
  const fail = (detail: string) => new DatasetError(`${PLACES_FILE}: place ${row.id}: ${detail}`);

  const type = PLACE_TYPES.find((value) => value === row.category);
  if (type === undefined) {
    throw fail(`category "${row.category}" is not in the type list of the contract`);
  }
  if (TYPE_NAMES[type] !== row.category_vi) {
    throw fail(`category_vi "${row.category_vi}" is not "${TYPE_NAMES[type]}", as the contract names ${type}`);
  }
  const slug = districtSlug(row.district);
  const district = DISTRICTS.find((value) => value === slug);
  if (district === undefined || DISTRICT_NAMES[district] !== row.district) {
    throw fail(`district "${row.district}" is not in the district list of the contract`);
  }

  let openingHours: WeeklyHours | null = null;
  if (row.opening_hours !== null) {
    try {
      openingHours = readWeek(row.opening_hours);
    } catch (error) {
      throw fail(messageOf(error));
    }
  }

  const parsed = placeRecordSchema.safeParse({
    id: row.id,
    name: row.name,
    nameEn: row.name_en,
    type,
    typeName: row.category_vi,
    district,
    districtName: row.district,
    address: row.address,
    location: { lat: row.lat, lng: row.lon, precision: row.coord_precision },
    description: row.description,
    setting: row.indoor_outdoor,
    priceLevel: row.price_level,
    ticketPriceVnd: row.ticket_price_vnd,
    typicalDurationMin: row.typical_duration_min,
    openingHours,
    openingHoursNote: row.opening_hours_note,
    interests: row.interests,
    menuItemCount,
    photo: photoOf(row.id, type),
    sources: row.sources,
    checkedOn: CHECKED_ON,
  });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw fail(issues.join('; '));
  }
  return parsed.data;
}

const MINUTES_PER_DAY = 24 * 60;

function minutesOf(time: string): number | null {
  const match = /^(\d{2}):([0-5]\d)$/.exec(time);
  if (match === null) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function clockOf(minutes: number): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * Reads one interval of the dataset. A close time after 24:00 is a time on the next day
 * (data/README.md): `17:00` to `26:00` closes at 02:00. The contract writes it as `02:00`,
 * and a close that is not later than the open ends on the next day.
 */
export function readInterval(open: string, close: string): Interval {
  const from = minutesOf(open);
  const to = minutesOf(close);
  if (from === null || to === null || from >= MINUTES_PER_DAY) {
    throw new DatasetError(`the interval ${open} to ${close} is not HH:MM to HH:MM`);
  }
  if (to <= from || to > from + MINUTES_PER_DAY) {
    throw new DatasetError(
      `the interval ${open} to ${close} must close after it opens, at most 24 hours later`,
    );
  }
  return { open, close: to <= MINUTES_PER_DAY ? close : clockOf(to - MINUTES_PER_DAY) };
}

function readWeek(hours: NonNullable<RawPlace['opening_hours']>): WeeklyHours {
  // The intervals of one day come in time order and do not overlap (contract, section 3).
  const readDay = (day: Weekday): Interval[] => {
    let lastClose = -1;
    return hours[day].map(([open, close]) => {
      const interval = readInterval(open, close);
      if ((minutesOf(open) ?? 0) < lastClose) {
        throw new DatasetError(
          `on ${day}, ${open} to ${close} overlaps or comes before the interval before it`,
        );
      }
      lastClose = minutesOf(close) ?? 0;
      return interval;
    });
  };
  return {
    mon: readDay('mon'),
    tue: readDay('tue'),
    wed: readDay('wed'),
    thu: readDay('thu'),
    fri: readDay('fri'),
    sat: readDay('sat'),
    sun: readDay('sun'),
  };
}

/**
 * A district name of the dataset as a slug of the contract: lower case, no accents, `đ` as `d`,
 * and each run of other characters as one `-`. "Thủ Đức (Quận 2)" is `thu-duc-quan-2`.
 */
export function districtSlug(name: string): string {
  return foldText(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function travelTimeLookup(
  raw: RawTravelTimes,
  placeIds: readonly string[],
): (fromPlaceId: string, toPlaceId: string) => TravelTime | null {
  const fail = (detail: string) => new DatasetError(`${TRAVEL_FILE}: ${detail}`);
  const size = raw.place_ids.length;
  const square = (rows: number[][]) =>
    rows.length === size && rows.every((row) => row.length === size);
  if (!square(raw.minutes) || !square(raw.distance_m)) {
    throw fail('minutes and distance_m must have one row and one column for each of place_ids');
  }

  // Look up by place_ids, never by the order of places.json (data/README.md).
  const index = new Map<string, number>();
  raw.place_ids.forEach((id, position) => {
    if (index.has(id)) throw fail(`place_ids lists ${id} twice`);
    index.set(id, position);
  });
  const known = new Set(placeIds);
  const missing = placeIds.filter((id) => !index.has(id));
  const unknown = raw.place_ids.filter((id) => !known.has(id));
  if (missing.length > 0 || unknown.length > 0) {
    throw fail(
      `the travel times do not cover the places of ${PLACES_FILE}: missing ${missing.join(', ') || 'none'}, unknown ${unknown.join(', ') || 'none'}`,
    );
  }

  const minutes = raw.minutes.map((row) => [...row]);
  const distances = raw.distance_m.map((row) => [...row]);
  return (fromPlaceId, toPlaceId) => {
    const from = index.get(fromPlaceId);
    const to = index.get(toPlaceId);
    if (from === undefined || to === undefined) return null;
    const time = minutes[from]?.[to];
    const distanceM = distances[from]?.[to];
    if (time === undefined || distanceM === undefined) return null;
    return { minutes: time, distanceM };
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
