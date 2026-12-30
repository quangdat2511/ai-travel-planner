// The response shapes of docs/contract/get-places.md, written from the contract
// and not imported from src/, so that a change in the code cannot change the test.
import type { Response } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';

export const PROBLEM_BASE = 'https://ai-travel-planner.example/problems/';

export const PROBLEM_TABLE = {
  validation: { status: 400, title: 'Invalid request' },
  'invalid-cursor': { status: 400, title: 'Invalid cursor' },
  unauthenticated: { status: 401, title: 'Sign-in required' },
  forbidden: { status: 403, title: 'Not allowed' },
  'group-not-found': { status: 404, title: 'Group not found' },
  'not-found': { status: 404, title: 'Not found' },
  'method-not-allowed': { status: 405, title: 'Method not allowed' },
  internal: { status: 500, title: 'Internal error' },
  // docs/contract/auth.md, section 2.
  'invalid-credentials': { status: 401, title: 'Wrong email or password' },
  'email-taken': { status: 409, title: 'Email already used' },
  // docs/contract/groups.md, section 2.
  'invite-not-found': { status: 404, title: 'Invite not found' },
  // docs/contract/plans.md, section 3.
  'trip-not-found': { status: 404, title: 'Trip not found' },
  'plan-not-found': { status: 404, title: 'Plan not found' },
  'invalid-plan-state': { status: 409, title: 'Invalid plan state' },
  // docs/contract/posts.md, section 2.
  'invalid-post-state': { status: 409, title: 'Invalid post state' },
  // plans.md, section 3: an edit from an old revision.
  'edit-conflict': { status: 409, title: 'Edit conflict' },
  'plan-invalid': { status: 422, title: 'Plan breaks a rule' },
  'check-in-required': { status: 403, title: 'Check-in required' },
  'rate-limited': { status: 429, title: 'Too many requests' },
  'model-unavailable': { status: 503, title: 'Model unavailable' },
} as const;

export type Slug = keyof typeof PROBLEM_TABLE;

// Section 3: the type list, with the Vietnamese name of each type.
export const TYPES = [
  'museum',
  'landmark',
  'religious_site',
  'park_nature',
  'entertainment',
  'art_culture',
  'shopping_mall',
  'market',
  'street_food',
  'restaurant',
  'cafe',
  'nightlife',
] as const;
export type TypeValue = (typeof TYPES)[number];

export const TYPE_NAMES: Record<TypeValue, string> = {
  museum: 'Bảo tàng',
  landmark: 'Địa danh & công trình',
  religious_site: 'Chùa, nhà thờ, đền',
  park_nature: 'Công viên & thiên nhiên',
  entertainment: 'Vui chơi giải trí',
  art_culture: 'Nghệ thuật, workshop & show',
  shopping_mall: 'Trung tâm thương mại',
  market: 'Chợ',
  street_food: 'Ăn vặt & quán bình dân',
  restaurant: 'Nhà hàng',
  cafe: 'Cà phê & trà',
  nightlife: 'Bar & về đêm',
};

// Section 3: the district list, with the name that the dataset writes.
export const DISTRICTS = [
  'quan-1',
  'quan-3',
  'quan-4',
  'quan-5',
  'quan-6',
  'quan-7',
  'quan-8',
  'quan-10',
  'quan-11',
  'binh-tan',
  'binh-thanh',
  'can-gio',
  'cu-chi',
  'go-vap',
  'phu-nhuan',
  'tan-binh',
  'tan-phu',
  'thu-duc',
  'thu-duc-quan-2',
  'thu-duc-quan-9',
] as const;
export type DistrictValue = (typeof DISTRICTS)[number];

export const DISTRICT_NAMES: Record<DistrictValue, string> = {
  'quan-1': 'Quận 1',
  'quan-3': 'Quận 3',
  'quan-4': 'Quận 4',
  'quan-5': 'Quận 5',
  'quan-6': 'Quận 6',
  'quan-7': 'Quận 7',
  'quan-8': 'Quận 8',
  'quan-10': 'Quận 10',
  'quan-11': 'Quận 11',
  'binh-tan': 'Bình Tân',
  'binh-thanh': 'Bình Thạnh',
  'can-gio': 'Cần Giờ',
  'cu-chi': 'Củ Chi',
  'go-vap': 'Gò Vấp',
  'phu-nhuan': 'Phú Nhuận',
  'tan-binh': 'Tân Bình',
  'tan-phu': 'Tân Phú',
  'thu-duc': 'Thủ Đức',
  'thu-duc-quan-2': 'Thủ Đức (Quận 2)',
  'thu-duc-quan-9': 'Thủ Đức (Quận 9)',
};

// Section 3: the interest list.
export const INTERESTS = [
  'history',
  'culture',
  'art',
  'architecture',
  'religion',
  'nature',
  'photography',
  'food',
  'street_food',
  'cafe',
  'nightlife',
  'shopping',
  'entertainment',
  'local_life',
  'family',
  'music',
  'view',
] as const;

const COVERS = ['hours', 'prices', 'menu', 'address', 'status'] as const;

const text = (max: number) => z.string().min(1).max(max);

const interval = z.strictObject({
  open: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  close: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/),
});
const day = z.array(interval).max(4);

export const placeSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  name: text(120),
  nameEn: text(120).nullable(),
  type: z.enum(TYPES),
  typeName: z.string(),
  district: z.enum(DISTRICTS),
  districtName: z.string(),
  address: text(200),
  location: z.strictObject({
    lat: z.number().min(10.3).max(11.2),
    lng: z.number().min(106.3).max(107.1),
    precision: z.enum(['poi', 'street']),
  }),
  description: text(500),
  setting: z.enum(['indoor', 'outdoor']),
  priceLevel: z.int().min(1).max(4),
  ticketPriceVnd: z.int().min(0),
  typicalDurationMin: z.int().min(1).max(1440),
  openingHours: z
    .strictObject({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day })
    .nullable(),
  openingHoursNote: text(500).nullable(),
  interests: z.array(z.enum(INTERESTS)),
  status: z.enum(['checked', 'incomplete']),
  photo: z
    .strictObject({
      url: z.url({ protocol: /^https$/ }),
      credit: z.string().min(1),
      pageUrl: z.url({ protocol: /^https$/ }),
      illustration: z.boolean(),
    })
    .nullable(),
  sources: z.array(z.strictObject({ url: z.url(), covers: z.array(z.enum(COVERS)).min(1) })).min(1),
  checkedOn: z.iso.date(),
  me: z.strictObject({ wantToGo: z.boolean(), visited: z.boolean() }).optional(),
  group: z
    .strictObject({
      memberCount: z.int().min(1),
      wantToGoCount: z.int().min(0),
      visitedCount: z.int().min(0),
    })
    .optional(),
});

export type PlaceBody = z.infer<typeof placeSchema>;

export const pageSchema = z.strictObject({
  items: z.array(placeSchema),
  nextCursor: z.string().min(1).max(1024).nullable(),
});

export type PageBody = z.infer<typeof pageSchema>;

const problemSchema = z.strictObject({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string().min(1),
  errors: z
    .array(z.strictObject({ parameter: z.string(), detail: z.string().min(1) }))
    .min(1)
    .optional(),
  // plans.md, section 5.8: only `edit-conflict` carries the plan as it is now.
  currentPlan: z.record(z.string(), z.unknown()).optional(),
});

export type ProblemBody = z.infer<typeof problemSchema>;

/** Checks a 200 page against sections 3 and 4.6 and returns the parsed body. */
export function expectPage(res: Response): PageBody {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.headers['content-type']).toMatch(/^application\/json/);
  const parsed = pageSchema.safeParse(res.body);
  expect(parsed.error?.issues ?? [], 'page shape').toEqual([]);
  if (!parsed.success) throw parsed.error;
  const page = parsed.data;
  for (const item of page.items) {
    expect(item.typeName, item.id).toBe(TYPE_NAMES[item.type]);
    expect(item.districtName, item.id).toBe(DISTRICT_NAMES[item.district]);
    expect(new Set(item.interests).size, `${item.id} repeats an interest`).toBe(
      item.interests.length,
    );
    for (const source of item.sources) {
      expect(new Set(source.covers).size, `${item.id} repeats a cover`).toBe(source.covers.length);
    }
    if (item.group !== undefined) {
      expect(item.group.wantToGoCount).toBeLessThanOrEqual(item.group.memberCount);
      expect(item.group.visitedCount).toBeLessThanOrEqual(item.group.memberCount);
    }
  }
  return page;
}

/** Checks a problem details response against section 2 and returns the body. */
export function expectProblem(res: Response, slug: Slug): ProblemBody {
  const { status, title } = PROBLEM_TABLE[slug];
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(res.headers['cache-control']).toBe('no-store');
  const parsed = problemSchema.safeParse(res.body);
  expect(parsed.error?.issues ?? [], 'problem shape').toEqual([]);
  if (!parsed.success) throw parsed.error;
  const body = parsed.data;
  expect(body.type).toBe(PROBLEM_BASE + slug);
  expect(body.title).toBe(title);
  expect(body.status).toBe(status);
  if (slug === 'validation' || slug === 'plan-invalid') expect(body.errors).toBeDefined();
  else expect(body).not.toHaveProperty('errors');
  if (slug === 'edit-conflict') expect(body.currentPlan).toBeDefined();
  else expect(body).not.toHaveProperty('currentPlan');
  return body;
}

export function ids(page: PageBody): string[] {
  return page.items.map((item) => item.id);
}

export function varyHeaders(res: Response): string[] {
  const vary = res.headers.vary;
  return typeof vary === 'string' ? vary.split(',').map((name) => name.trim().toLowerCase()) : [];
}
