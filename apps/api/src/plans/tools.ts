import { z } from 'zod';
import type { AccountRepository } from '../auth/accounts.js';
import type { MenuItem } from '../data/dataset.js';
import type { GroupRepository } from '../groups/repository.js';
import { DISTRICTS, ID_PATTERN, INTERESTS, PLACE_TYPES, type Interest } from '../places/catalog.js';
import { isOpenAt } from '../places/hours.js';
import { placeStatus, type PlaceRecord } from '../places/place.js';
import type { PlaceRepository } from '../places/repository.js';
import { compareCodePoints, foldText } from '../places/text.js';
import { travelerProfile } from '../users/profile.js';
import type { UserPlaceRepository } from '../users/user-places.js';
import type { PlanCatalog } from './catalog.js';
import { computeCost } from './cost.js';
import { RAIN_LIMIT_PERCENT, vietnamHolidaysInRange, type Forecast } from './forecast.js';
import type { ModelToolDefinition } from './model-client.js';
import { planSchema } from './schedule.js';
import type { SpendingLimits } from './spending.js';
import { dateOfDayNumber, dayNumberOf, hourNumberOf } from './time.js';
import { validatePlan } from './validator.js';

// The seven JSON tools are the only way a model touches data (issue #12).
// Every argument is validated with zod, and user/group identity always comes from the session.

export const TOOL_NAMES = [
  'get_profile',
  'search_places',
  'get_menu',
  'get_travel_time',
  'get_weather',
  'compute_cost',
  'validate_plan',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolErrorCode =
  | 'unknown_tool'
  | 'invalid_arguments'
  | 'forbidden_argument'
  | 'forbidden'
  | 'not_found'
  | 'invalid_references'
  | 'unavailable';

export interface ToolValidationIssue {
  path: string;
  message: string;
}

export interface ToolError {
  code: ToolErrorCode;
  message: string;
  issues?: readonly ToolValidationIssue[];
}

export type ToolResult<T = unknown> = { ok: true; data: T } | { ok: false; error: ToolError };

export interface ToolLogEntry {
  tool: string;
  arguments: unknown;
  ok: boolean;
  summary: string;
  startedAt: string;
  durationMs: number;
}

export interface ToolContext {
  /** Always from the authenticated session, never from model arguments. */
  userId: string;
  /** Always from the session's trip/group, or null for a solo plan. */
  groupId: string | null;
  /** Always built by the backend from the session and group. */
  spending: SpendingLimits;
  /** Optional log array where each invocation is recorded. */
  toolLog?: ToolLogEntry[];
  /** Optional callback invoked after each tool call is logged. */
  onToolCall?: (entry: ToolLogEntry) => void;
}

export interface ToolDeps {
  accounts: AccountRepository;
  userPlaces: UserPlaceRepository;
  groups: GroupRepository;
  places: PlaceRepository;
  catalog: PlanCatalog;
  menuOf: (placeId: string) => readonly MenuItem[];
  forecast?: Forecast | null;
  loadForecast?: (startDate: string, endDate: string) => Promise<Forecast | null>;
  now?: () => Date;
}

const FORBIDDEN_IDENTITY_KEYS = new Set([
  'userId',
  'user_id',
  'memberId',
  'member_id',
  'groupId',
  'group_id',
]);

const MAX_SEARCH_LIMIT = 20;
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_MENU_ITEMS = 8;
const MAX_TRAVEL_PLACE_IDS = 10;
const MAX_WEATHER_DAYS = 14;

const idSchema = z
  .string()
  .regex(ID_PATTERN, 'must be an id of 1 to 64 characters from a-z, 0-9 and -');

const getMenuInputSchema = z
  .object({
    placeId: idSchema.optional(),
    placeIds: z.array(idSchema).min(1).max(12).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.placeId === undefined && val.placeIds === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['placeId'],
        message: 'Provide placeId or placeIds.',
      });
    }
  });

const getTravelTimeInputSchema = z
  .object({
    placeIds: z.array(idSchema).min(2).max(MAX_TRAVEL_PLACE_IDS),
    allPairs: z.boolean().optional(),
  })
  .strict();

const planInputSchema = z
  .object({
    plan: planSchema,
  })
  .strict();

const PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    plan: {
      type: 'object',
      properties: {
        days: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              date: { type: 'string', format: 'date' },
              stops: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    placeId: { type: 'string' },
                    arrive: { type: 'string' },
                    leave: { type: 'string' },
                    items: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          memberId: { type: 'string' },
                          itemId: { type: 'string' },
                        },
                        required: ['memberId', 'itemId'],
                        additionalProperties: false,
                      },
                    },
                  },
                  required: ['placeId', 'arrive', 'leave', 'items'],
                  additionalProperties: false,
                },
              },
            },
            required: ['date', 'stops'],
            additionalProperties: false,
          },
        },
      },
      required: ['days'],
      additionalProperties: false,
    },
  },
  required: ['plan'],
  additionalProperties: false,
};

const getWeatherInputSchema = z
  .object({
    startDate: z.iso.date(),
    endDate: z.iso.date().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const start = dayNumberOf(val.startDate);
    const end = dayNumberOf(val.endDate ?? val.startDate);
    if (end < start) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'must be on or after startDate',
      });
    } else if (end - start + 1 > MAX_WEATHER_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: `must be at most ${MAX_WEATHER_DAYS} days`,
      });
    }
  });

const clockSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM from 00:00 to 23:59');

const openAtSchema = z.union([
  z.iso.datetime({ offset: true }),
  z.object({ date: z.iso.date(), time: clockSchema }).strict(),
]);

const searchPlacesInputSchema = z
  .object({
    types: z.array(z.enum(PLACE_TYPES)).min(1).max(PLACE_TYPES.length).optional(),
    districts: z.array(z.enum(DISTRICTS)).min(1).max(DISTRICTS.length).optional(),
    priceLevels: z.array(z.int().min(1).max(4)).min(1).max(4).optional(),
    interests: z.array(z.enum(INTERESTS)).min(1).max(INTERESTS.length).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    openAt: openAtSchema.optional(),
    excludeVisited: z.boolean().optional(),
    limit: z.int().min(1).max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT),
  })
  .strict();

const getProfileInputSchema = z.object({}).strict();

interface ToolSpec<Schema extends z.ZodType> {
  definition: ModelToolDefinition;
  schema: Schema;
  run: (args: z.output<Schema>, context: ToolContext, deps: ToolDeps) => Promise<ToolResult>;
  summarize: (result: ToolResult) => string;
}

function makeTool<Schema extends z.ZodType>(spec: ToolSpec<Schema>): ToolSpec<z.ZodType> {
  return {
    definition: spec.definition,
    schema: spec.schema,
    run: (args, context, deps) => spec.run(args as z.output<Schema>, context, deps),
    summarize: spec.summarize,
  };
}

const getProfileSpec = makeTool({
  definition: {
    name: 'get_profile',
    description:
      'Get interests and visited place IDs for the session user or all members of the session group. Never returns names or emails.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  schema: getProfileInputSchema,
  run: async (_args, context, deps) => {
    if (context.groupId !== null) {
      const memberIds = await deps.groups.memberIds(context.groupId);
      if (!memberIds?.includes(context.userId)) {
        return {
          ok: false,
          error: {
            code: 'forbidden',
            message: 'The session user is not a member of the session group.',
          },
        };
      }

      const members: {
        memberId: string;
        interests: readonly Interest[];
        visitedPlaceIds: readonly string[];
      }[] = [];
      const interestSet = new Set<Interest>();
      const visitedSet = new Set<string>();

      for (const memberId of memberIds) {
        const profile = await travelerProfile(memberId, {
          accounts: deps.accounts,
          userPlaces: deps.userPlaces,
        });
        if (profile === null) continue;
        members.push({
          memberId,
          interests: profile.interests,
          visitedPlaceIds: profile.visitedPlaceIds,
        });
        for (const interest of profile.interests) interestSet.add(interest);
        for (const placeId of profile.visitedPlaceIds) visitedSet.add(placeId);
      }

      return {
        ok: true,
        data: {
          mode: 'group' as const,
          members,
          combinedInterests: [...interestSet].sort(compareCodePoints),
          visitedPlaceIds: [...visitedSet].sort(compareCodePoints),
        },
      };
    }

    const profile = await travelerProfile(context.userId, {
      accounts: deps.accounts,
      userPlaces: deps.userPlaces,
    });
    if (profile === null) {
      return {
        ok: false,
        error: {
          code: 'not_found',
          message: 'The session user profile was not found.',
        },
      };
    }

    return {
      ok: true,
      data: {
        mode: 'solo' as const,
        members: [
          {
            memberId: context.userId,
            interests: profile.interests,
            visitedPlaceIds: profile.visitedPlaceIds,
          },
        ],
        combinedInterests: profile.interests,
        visitedPlaceIds: profile.visitedPlaceIds,
      },
    };
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { mode: string; members: unknown[] };
    return `${data.mode} profile (${data.members.length} members)`;
  },
});

function openAtInstantMs(openAt: z.output<typeof openAtSchema>): number {
  if (typeof openAt === 'string') return Date.parse(openAt);
  return Date.parse(`${openAt.date}T${openAt.time}:00+07:00`);
}

function summarizePlace(place: PlaceRecord) {
  return {
    id: place.id,
    name: place.name,
    nameEn: place.nameEn,
    type: place.type,
    district: place.district,
    setting: place.setting,
    priceLevel: place.priceLevel,
    ticketPriceVnd: place.ticketPriceVnd,
    typicalDurationMin: place.typicalDurationMin,
    interests: place.interests,
    openingHours: place.openingHours,
    description: place.description,
  };
}

async function sessionVisitedPlaceIds(
  context: ToolContext,
  deps: ToolDeps,
): Promise<ReadonlySet<string>> {
  if (context.groupId === null) {
    return deps.userPlaces.visitedPlaceIds(context.userId);
  }
  const memberIds = await deps.groups.memberIds(context.groupId);
  if (!memberIds?.includes(context.userId)) {
    return new Set();
  }
  const visited = new Set<string>();
  for (const memberId of memberIds) {
    for (const placeId of await deps.userPlaces.visitedPlaceIds(memberId)) {
      visited.add(placeId);
    }
  }
  return visited;
}

const searchPlacesSpec = makeTool({
  definition: {
    name: 'search_places',
    description:
      'Search verified places by type, district, priceLevel (1-4), opening time, interests, or keyword. Returns at most 20 complete places.',
    parameters: {
      type: 'object',
      properties: {
        types: { type: 'array', items: { type: 'string', enum: [...PLACE_TYPES] } },
        districts: { type: 'array', items: { type: 'string', enum: [...DISTRICTS] } },
        priceLevels: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 4 } },
        interests: { type: 'array', items: { type: 'string', enum: [...INTERESTS] } },
        q: { type: 'string', minLength: 1, maxLength: 100 },
        openAt: {
          description: 'ISO datetime with offset or { date: YYYY-MM-DD, time: HH:MM } in city time',
        },
        excludeVisited: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_SEARCH_LIMIT },
      },
      additionalProperties: false,
    },
  },
  schema: searchPlacesInputSchema,
  run: async (args, context, deps) => {
    const all = await deps.places.list();
    const visited = args.excludeVisited ? await sessionVisitedPlaceIds(context, deps) : null;
    const typeSet = args.types ? new Set(args.types) : null;
    const districtSet = args.districts ? new Set(args.districts) : null;
    const priceSet = args.priceLevels ? new Set(args.priceLevels) : null;
    const interestSet = args.interests ? new Set(args.interests) : null;
    const needle = args.q !== undefined ? foldText(args.q) : null;
    const openMs = args.openAt !== undefined ? openAtInstantMs(args.openAt) : null;

    const matched = all.filter((place) => {
      // Rule P4: never return places missing opening hours, ticket price, or menu items.
      if (placeStatus(place) !== 'checked') return false;
      if (place.openingHours === null) return false;
      if (typeSet !== null && !typeSet.has(place.type)) return false;
      if (districtSet !== null && !districtSet.has(place.district)) return false;
      if (priceSet !== null && !priceSet.has(place.priceLevel)) return false;
      if (interestSet !== null && !place.interests.some((i) => interestSet.has(i))) return false;
      if (visited?.has(place.id)) return false;
      if (openMs !== null && !isOpenAt(place.openingHours, openMs)) return false;
      if (needle !== null) {
        const haystack = foldText(`${place.name} ${place.nameEn ?? ''} ${place.description}`);
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });

    const sorted = [...matched].sort((a, b) => {
      if (interestSet !== null) {
        const aScore = a.interests.filter((i) => interestSet.has(i)).length;
        const bScore = b.interests.filter((i) => interestSet.has(i)).length;
        if (aScore !== bScore) return bScore - aScore;
      }
      return compareCodePoints(a.id, b.id);
    });

    const limited = sorted.slice(0, args.limit);
    return {
      ok: true,
      data: {
        totalMatched: sorted.length,
        returnedCount: limited.length,
        places: limited.map(summarizePlace),
      },
    };
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { returnedCount: number; totalMatched: number };
    return `returned ${data.returnedCount} of ${data.totalMatched} places`;
  },
});

function readPlaceMenu(
  placeId: string,
  deps: ToolDeps,
): ToolResult<{
  placeId: string;
  placeName: string;
  ticketPriceVnd: number;
  items: { itemId: string; name: string; kind: string; priceVnd: number }[];
}> {
  const place = deps.catalog.place(placeId);
  if (place === undefined) {
    return {
      ok: false,
      error: {
        code: 'not_found',
        message: `Place ${placeId} does not exist.`,
      },
    };
  }
  if (placeStatus(place) !== 'checked') {
    return {
      ok: false,
      error: {
        code: 'unavailable',
        message: `Place ${placeId} does not have complete hours and menu.`,
      },
    };
  }
  const items = deps
    .menuOf(place.id)
    .slice(0, MAX_MENU_ITEMS)
    .map((item) => ({
      itemId: item.itemId,
      name: item.name,
      kind: item.kind,
      priceVnd: item.priceVnd,
    }));
  return {
    ok: true,
    data: {
      placeId: place.id,
      placeName: place.name,
      ticketPriceVnd: place.ticketPriceVnd,
      items,
    },
  };
}

const getMenuSpec = makeTool({
  definition: {
    name: 'get_menu',
    description:
      'Get up to 8 menu items or tickets with integer VND prices for one placeId or a batch of placeIds.',
    parameters: {
      type: 'object',
      properties: {
        placeId: { type: 'string', pattern: '^[a-z0-9-]{1,64}$' },
        placeIds: {
          type: 'array',
          items: { type: 'string', pattern: '^[a-z0-9-]{1,64}$' },
          minItems: 1,
          maxItems: 12,
        },
      },
      additionalProperties: false,
    },
  },
  schema: getMenuInputSchema,
  run: (args, _context, deps) => {
    if (args.placeIds !== undefined && args.placeId === undefined) {
      const menus = [];
      for (const id of args.placeIds) {
        const res = readPlaceMenu(id, deps);
        if (!res.ok) return Promise.resolve(res);
        menus.push(res.data);
      }
      return Promise.resolve({ ok: true, data: { menus } });
    }
    return Promise.resolve(readPlaceMenu(args.placeId ?? args.placeIds?.[0] ?? '', deps));
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { placeId?: string; items?: unknown[]; menus?: unknown[] };
    if (Array.isArray(data.menus)) return `menus for ${data.menus.length} places`;
    return `${data.placeId ?? 'place'}: ${data.items?.length ?? 0} menu items`;
  },
});

function lookupTravelLeg(catalog: PlanCatalog, fromPlaceId: string, toPlaceId: string) {
  const travel = catalog.travelTime(fromPlaceId, toPlaceId);
  if (travel === null) {
    return { fromPlaceId, toPlaceId, known: false, minutes: null, distanceM: null };
  }
  return {
    fromPlaceId,
    toPlaceId,
    known: true,
    minutes: travel.minutes,
    distanceM: travel.distanceM,
  };
}

const getTravelTimeSpec = makeTool({
  definition: {
    name: 'get_travel_time',
    description:
      'Look up motorbike travel time (minutes, including 3 min parking) and road distance (meters) between placeIds.',
    parameters: {
      type: 'object',
      properties: {
        placeIds: {
          type: 'array',
          minItems: 2,
          maxItems: MAX_TRAVEL_PLACE_IDS,
          items: { type: 'string', pattern: '^[a-z0-9-]{1,64}$' },
        },
        allPairs: { type: 'boolean' },
      },
      required: ['placeIds'],
      additionalProperties: false,
    },
  },
  schema: getTravelTimeInputSchema,
  run: (args, _context, deps) => {
    const legs = [];
    for (let i = 0; i < args.placeIds.length - 1; i++) {
      const fromId = args.placeIds[i];
      const toId = args.placeIds[i + 1];
      if (fromId !== undefined && toId !== undefined) {
        legs.push(lookupTravelLeg(deps.catalog, fromId, toId));
      }
    }

    const pairs = args.allPairs
      ? args.placeIds.flatMap((fromId, i) =>
          args.placeIds
            .filter((_, j) => i !== j)
            .map((toId) => lookupTravelLeg(deps.catalog, fromId, toId)),
        )
      : undefined;

    return Promise.resolve({
      ok: true,
      data: pairs !== undefined ? { legs, pairs } : { legs },
    });
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { legs: unknown[]; pairs?: unknown[] };
    return data.pairs !== undefined
      ? `${data.legs.length} legs, ${data.pairs.length} pairs`
      : `${data.legs.length} legs`;
  },
});

const getWeatherSpec = makeTool({
  definition: {
    name: 'get_weather',
    description:
      'Get hourly rain probability (percent) and Vietnam public holidays for a date range (YYYY-MM-DD, city time UTC+7).',
    parameters: {
      type: 'object',
      properties: {
        startDate: { type: 'string', format: 'date' },
        endDate: { type: 'string', format: 'date' },
      },
      required: ['startDate'],
      additionalProperties: false,
    },
  },
  schema: getWeatherInputSchema,
  run: async (args, _context, deps) => {
    const endDate = args.endDate ?? args.startDate;
    const forecast =
      deps.forecast ??
      (deps.loadForecast !== undefined ? await deps.loadForecast(args.startDate, endDate) : null);

    const startDay = dayNumberOf(args.startDate);
    const endDay = dayNumberOf(endDate);
    const hours: {
      date: string;
      hour: number;
      probabilityPercent: number | null;
      rainRisk: boolean;
    }[] = [];

    if (forecast !== null) {
      for (let day = startDay; day <= endDay; day++) {
        const date = dateOfDayNumber(day);
        for (let hour = 0; hour < 24; hour++) {
          const key = hourNumberOf(date, hour);
          if (!forecast.rainPercentByHour.has(key)) continue;
          const probabilityPercent = forecast.rainPercentByHour.get(key) ?? null;
          hours.push({
            date,
            hour,
            probabilityPercent,
            rainRisk: probabilityPercent !== null && probabilityPercent > RAIN_LIMIT_PERCENT,
          });
        }
      }
    }

    const holidays = vietnamHolidaysInRange(args.startDate, endDate);
    return {
      ok: true,
      data: {
        startDate: args.startDate,
        endDate,
        rainLimitPercent: RAIN_LIMIT_PERCENT,
        hours,
        holidays,
      },
    };
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { hours: unknown[]; holidays: unknown[] };
    return `${data.hours.length} hours, ${data.holidays.length} holidays`;
  },
});

const computeCostSpec = makeTool({
  definition: {
    name: 'compute_cost',
    description:
      'Compute exact per-member and total cost in integer VND from the dataset menu for a proposed plan.',
    parameters: PLAN_JSON_SCHEMA,
  },
  schema: planInputSchema,
  run: (args, context, deps) => {
    const result = computeCost(args.plan, deps.catalog, context.spending);
    if (!result.ok) {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'invalid_references',
          message: 'Plan references an unknown place, menu item, or non-session member.',
          issues: result.issues.map((issue) => ({
            path: issue.path,
            message: issue.message,
          })),
        },
      });
    }
    return Promise.resolve({ ok: true, data: result.cost });
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { totalVnd: number };
    return `total ${data.totalVnd} VND`;
  },
});

const validatePlanSpec = makeTool({
  definition: {
    name: 'validate_plan',
    description:
      'Run all five validation rules (V1 references, V2 opening hours, V3 travel time, V4 spending limits, V5 rain risk) on a proposed plan.',
    parameters: PLAN_JSON_SCHEMA,
  },
  schema: planInputSchema,
  run: async (args, context, deps) => {
    let forecast = deps.forecast ?? null;
    if (forecast === null && deps.loadForecast !== undefined) {
      const dates = args.plan.days.map((d) => d.date).sort(compareCodePoints);
      const startDate = dates[0];
      const endDate = dates[dates.length - 1];
      if (startDate !== undefined && endDate !== undefined) {
        forecast = await deps.loadForecast(startDate, endDate);
      }
    }

    const result = validatePlan(args.plan, {
      catalog: deps.catalog,
      spending: context.spending,
      forecast,
    });
    return {
      ok: true,
      data: {
        valid: result.ok,
        violations: result.violations,
      },
    };
  },
  summarize: (result) => {
    if (!result.ok) return `error: ${result.error.code}`;
    const data = result.data as { valid: boolean; violations: unknown[] };
    return data.valid ? 'valid (0 violations)' : `invalid (${data.violations.length} violations)`;
  },
});

const TOOL_REGISTRY = new Map<string, ToolSpec<z.ZodType>>([
  ['get_profile', getProfileSpec],
  ['search_places', searchPlacesSpec],
  ['get_menu', getMenuSpec],
  ['get_travel_time', getTravelTimeSpec],
  ['get_weather', getWeatherSpec],
  ['compute_cost', computeCostSpec],
  ['validate_plan', validatePlanSpec],
]);

export const PLAN_TOOL_DEFINITIONS: readonly ModelToolDefinition[] = [
  ...TOOL_REGISTRY.values(),
].map((spec) => spec.definition);

function parseRawArguments(
  rawArgs: string | Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: ToolError } {
  let parsed: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (trimmed === '') {
      parsed = {};
    } else {
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        return {
          ok: false,
          error: {
            code: 'invalid_arguments',
            message: 'Arguments must be valid JSON.',
          },
        };
      }
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: {
        code: 'invalid_arguments',
        message: 'Arguments must be a JSON object.',
      },
    };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function findForbiddenIdentityKeys(args: Record<string, unknown>): string[] {
  return Object.keys(args).filter((key) => FORBIDDEN_IDENTITY_KEYS.has(key));
}

function recordToolLog(
  context: ToolContext,
  tool: string,
  args: unknown,
  ok: boolean,
  summary: string,
  startedAt: Date,
  finishedAt: Date,
): void {
  const entry: ToolLogEntry = {
    tool,
    arguments: args,
    ok,
    summary,
    startedAt: startedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
  };
  context.toolLog?.push(entry);
  context.onToolCall?.(entry);
}

/**
 * Executes one of the planning tools with strict zod validation and session-bound identity.
 * Never throws on bad model input: returns a structured `ToolResult` instead.
 */
export async function executePlanTool(
  toolName: string,
  rawArgs: string | Record<string, unknown>,
  context: ToolContext,
  deps: ToolDeps,
): Promise<ToolResult> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();

  const finish = (result: ToolResult, loggedArgs: unknown, summary: string): ToolResult => {
    recordToolLog(context, toolName, loggedArgs, result.ok, summary, startedAt, now());
    return result;
  };

  const spec = TOOL_REGISTRY.get(toolName);
  if (spec === undefined) {
    const result: ToolResult = {
      ok: false,
      error: {
        code: 'unknown_tool',
        message: `Unknown tool "${toolName}".`,
      },
    };
    return finish(result, rawArgs, `error: unknown_tool (${toolName})`);
  }

  const parsedRaw = parseRawArguments(rawArgs);
  if (!parsedRaw.ok) {
    const result: ToolResult = { ok: false, error: parsedRaw.error };
    return finish(result, rawArgs, `error: ${parsedRaw.error.code}`);
  }

  const forbiddenKeys = findForbiddenIdentityKeys(parsedRaw.value);
  if (forbiddenKeys.length > 0) {
    const result: ToolResult = {
      ok: false,
      error: {
        code: 'forbidden_argument',
        message: `Arguments ${forbiddenKeys.join(', ')} are not allowed; user and group identity are taken from the session.`,
        issues: forbiddenKeys.map((key) => ({
          path: key,
          message: 'forbidden session identity argument',
        })),
      },
    };
    return finish(
      result,
      parsedRaw.value,
      `error: forbidden_argument (${forbiddenKeys.join(', ')})`,
    );
  }

  const validated = spec.schema.safeParse(parsedRaw.value);
  if (!validated.success) {
    const issues: ToolValidationIssue[] = validated.error.issues.map((issue) => ({
      path: issue.path.length === 0 ? 'arguments' : issue.path.join('.'),
      message: issue.message,
    }));
    const result: ToolResult = {
      ok: false,
      error: {
        code: 'invalid_arguments',
        message: 'Tool arguments failed validation.',
        issues,
      },
    };
    return finish(result, parsedRaw.value, `error: invalid_arguments (${issues.length} issues)`);
  }

  const result = await spec.run(validated.data, context, deps);
  return finish(result, validated.data, spec.summarize(result));
}
