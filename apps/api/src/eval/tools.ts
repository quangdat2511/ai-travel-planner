import { z } from 'zod';
import type { Dataset } from '../data/dataset.js';
import { isOpenAt } from '../places/hours.js';
import { placeStatus, type PlaceRecord } from '../places/place.js';
import { compareCodePoints, foldText } from '../places/text.js';
import type { PlanCatalog } from '../plans/catalog.js';
import { RAIN_LIMIT_PERCENT } from '../plans/forecast.js';
import type { ModelToolDefinition } from '../plans/model-client.js';
import { dayNumberOf, intervalSpan, MINUTES_PER_DAY, weekdayOfDayNumber } from '../plans/time.js';
import {
  clockToMinutes,
  evalStopSchema,
  membersOfRequest,
  type EvalRequest,
  type EvalToolLogLine,
} from './types.js';
import { computeEvalCost, validateEvalStops } from './validator.js';
import { inForecastWindow, type EvalWeatherData } from './weather.js';

const MAX_SEARCH_RESULTS = 8;
const FIRST_STOP_OPTIONS_PER_DATE = 4;

const clockSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'must be HH:MM from 00:00 to 24:00');

const searchPlacesArgsSchema = z
  .object({
    type: z.string().min(1).optional(),
    district: z.string().min(1).optional(),
    setting: z.enum(['indoor', 'outdoor']).optional(),
    date: z.iso.date().optional(),
    time: clockSchema.optional(),
    priceLevel: z.int().min(1).max(4).optional(),
  })
  .strict();

const getMenuArgsSchema = z.object({ place: z.string().min(1) }).strict();

const getTravelTimeArgsSchema = z
  .object({ from: z.string().min(1), to: z.string().min(1) })
  .strict();

const getWeatherArgsSchema = z
  .object({
    date: z.iso.date(),
    hour: z.int().min(0).max(23).optional(),
  })
  .strict();

const stopsArgsSchema = z.object({ stops: z.array(evalStopSchema) }).strict();

const EVAL_STOP_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    date: { type: 'string', description: 'YYYY-MM-DD' },
    place: { type: 'string', description: 'Place ID, e.g. p001' },
    start: { type: 'string', description: 'HH:MM start time' },
    end: { type: 'string', description: 'HH:MM end time' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: { type: 'string', description: 'Menu item ID, e.g. p001-1' },
          qty: { type: 'integer', minimum: 1 },
          for: { type: 'array', items: { type: 'string' }, minItems: 1 },
        },
        required: ['item'],
        additionalProperties: false,
      },
    },
  },
  required: ['date', 'place', 'start', 'end', 'items'],
  additionalProperties: false,
};

/**
 * The tools available to the eval model, using the schemas checked by `travel-eval/eval.mjs`.
 */
export const EVAL_TOOL_DEFINITIONS: readonly ModelToolDefinition[] = [
  {
    name: 'search_places',
    description:
      'Search verified Ho Chi Minh City places. Always returns firstStopOptions for all requested dates with a menu item, its price, and a visit window already verified for travel time, opening hours, rain, and budget.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        district: { type: 'string' },
        setting: { type: 'string', enum: ['indoor', 'outdoor'] },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        time: { type: 'string', description: 'HH:MM' },
        priceLevel: { type: 'integer', minimum: 1, maximum: 4 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_menu',
    description: 'Get menu items and entry tickets (with integer VND prices) for a place ID.',
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', minLength: 1 },
      },
      required: ['place'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_travel_time',
    description: 'Get motorbike travel time in minutes from one place ID to another.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', minLength: 1 },
        to: { type: 'string', minLength: 1 },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_weather',
    description:
      'Get frozen hourly rain probability (%) and holiday info from the data folder for a date (YYYY-MM-DD) and optional hour (0-23).',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD' },
        hour: { type: 'integer', minimum: 0, maximum: 23 },
      },
      required: ['date'],
      additionalProperties: false,
    },
  },
  {
    name: 'compute_cost',
    description: 'Compute exact per-person and group total VND cost for a list of stops.',
    parameters: {
      type: 'object',
      properties: {
        stops: { type: 'array', items: EVAL_STOP_JSON_SCHEMA },
      },
      required: ['stops'],
      additionalProperties: false,
    },
  },
  {
    name: 'validate_plan',
    description:
      'Validate a list of stops against all rules (opening hours, travel time from startingPoint and between stops, rain > 60% for outdoor, menu items per member, and budget caps).',
    parameters: {
      type: 'object',
      properties: {
        stops: { type: 'array', items: EVAL_STOP_JSON_SCHEMA },
      },
      required: ['stops'],
      additionalProperties: false,
    },
  },
];

export interface EvalToolContext {
  request: EvalRequest;
  dataset: Dataset;
  catalog: PlanCatalog;
  weather: EvalWeatherData;
  toolLog: EvalToolLogLine[];
}

function parseRawArgs(
  rawArguments: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; raw: string } {
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return { ok: true, value: parsed as Record<string, unknown> };
    }
    return { ok: false, raw: rawArguments };
  } catch {
    return { ok: false, raw: rawArguments };
  }
}

function summarizeSearchPlace(
  place: PlaceRecord,
  req: EvalRequest,
  dataset: Dataset,
): Record<string, unknown> {
  const requestedWeekdays = [...new Set(req.dates.map((d) => weekdayOfDayNumber(dayNumberOf(d))))];
  const hours: Record<string, string[]> = {};
  if (place.openingHours !== null) {
    for (const wd of requestedWeekdays) {
      hours[wd] = place.openingHours[wd].map((iv) => `${iv.open}-${iv.close}`);
    }
  }
  const menu = dataset.menuOf(place.id);
  const prices = menu.map((m) => m.priceVnd);
  const minPriceVnd = prices.length > 0 ? Math.min(...prices) : null;
  return {
    id: place.id,
    name: place.name,
    type: place.type,
    district: place.districtName,
    setting: place.setting,
    minPriceVnd,
    hours,
  };
}

function formatClock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

function firstStopOptions(places: readonly PlaceRecord[], context: EvalToolContext) {
  const { request, catalog, dataset, weather } = context;
  const members = membersOfRequest(request);
  const perPersonBudget =
    request.budget.kind === 'individual'
      ? request.budget.amount
      : Math.min(
          Math.floor(request.budget.total / members.length),
          ...members.map(({ cap }) => cap ?? Infinity),
        );
  const dailyShare = Math.floor(perPersonBudget / request.dates.length);
  const from = clockToMinutes(request.hours.from);
  const to = clockToMinutes(request.hours.to);
  const candidates = places.flatMap((place) => {
    const leg = catalog.travelTime(request.startingPoint, place.id);
    const item = dataset.menuOf(place.id).reduce<ReturnType<Dataset['menuOf']>[number] | undefined>(
      (cheapest, item) => cheapest === undefined || item.priceVnd < cheapest.priceVnd ? item : cheapest,
      undefined,
    );
    return leg !== null && item !== undefined && item.priceVnd <= perPersonBudget
      ? [{ place, item, earliest: from + leg.minutes }]
      : [];
  });

  return request.dates.map((date) => {
    const day = dayNumberOf(date);
    const dayStart = day * MINUTES_PER_DAY;
    const rain = inForecastWindow(request.asOf, date) ? weather.days.get(date)?.rain : undefined;
    const options = candidates.flatMap(({ place, item, earliest }) => {
      if (place.openingHours === null) return [];
      let bestStart = 0;
      let bestEnd = 0;
      for (const openingDay of [day - 1, day]) {
        for (const interval of place.openingHours[weekdayOfDayNumber(openingDay)]) {
          const { open, close } = intervalSpan(openingDay, interval);
          let start = Math.max(earliest, open - dayStart);
          const end = Math.min(to, close - dayStart);
          if (place.setting === 'outdoor' && rain !== undefined) {
            for (let hour = Math.floor(start / 60); hour < Math.ceil(end / 60); hour += 1) {
              if ((rain[hour] ?? 0) <= RAIN_LIMIT_PERCENT) continue;
              const dryEnd = hour * 60;
              if (dryEnd - start > bestEnd - bestStart) {
                bestStart = start;
                bestEnd = dryEnd;
              }
              start = (hour + 1) * 60;
            }
          }
          if (end - start > bestEnd - bestStart) {
            bestStart = start;
            bestEnd = end;
          }
        }
      }
      return bestEnd > bestStart
        ? [{
            place: place.id,
            name: place.name,
            type: place.type,
            from: formatClock(bestStart),
            to: formatClock(bestEnd),
            item: item.itemId,
            priceVnd: item.priceVnd,
          }]
        : [];
    });

    // Prefer choices whose combined cost fits across all days. Keep alternatives for uneven costs.
    const affordable = options.filter(({ priceVnd }) => priceVnd <= dailyShare);
    return {
      date,
      options: (affordable.length > 0 ? affordable : options).slice(0, FIRST_STOP_OPTIONS_PER_DATE),
    };
  });
}

/**
 * Executes one eval tool call and logs the model's verbatim call to `context.toolLog`
 * before any validation or transformation occurs (matching `travel-eval/README.md`).
 */
export function executeEvalTool(
  toolName: string,
  rawArguments: string,
  context: EvalToolContext,
): Record<string, unknown> {
  const parsedRaw = parseRawArgs(rawArguments);
  const seq = context.toolLog.length + 1;

  // Log verbatim as the model called it (invalid JSON logged as raw string).
  context.toolLog.push({
    requestId: context.request.id,
    seq,
    tool: toolName,
    args: parsedRaw.ok ? parsedRaw.value : parsedRaw.raw,
  });

  if (!parsedRaw.ok) {
    return { ok: false, error: 'Arguments must be a valid JSON object.' };
  }
  const args = parsedRaw.value;

  switch (toolName) {
    case 'get_profile':
      return { ok: false, error: 'Profile lookups are unavailable in eval.' };

    case 'search_places': {
      const checked = searchPlacesArgsSchema.safeParse(args);
      if (!checked.success) {
        return { ok: false, error: checked.error.issues.map((i) => i.message).join('; ') };
      }
      const q = checked.data;
      const typeNeedle = q.type !== undefined ? foldText(q.type) : null;
      const districtNeedle = q.district !== undefined ? foldText(q.district) : null;
      const requestedInterests = new Set(
        membersOfRequest(context.request).flatMap(({ id }) => context.request.interests[id] ?? []),
      );

      const matched = context.dataset.places.filter((place) => {
        if (placeStatus(place) !== 'checked' || place.openingHours === null) return false;
        if (q.setting !== undefined && place.setting !== q.setting) return false;
        if (q.priceLevel !== undefined && place.priceLevel !== q.priceLevel) return false;
        if (typeNeedle !== null) {
          const matchesType =
            foldText(place.type) === typeNeedle ||
            foldText(place.typeName) === typeNeedle ||
            place.interests.some((i) => foldText(i) === typeNeedle);
          if (!matchesType) return false;
        }
        if (districtNeedle !== null) {
          const matchesDistrict =
            foldText(place.district) === districtNeedle ||
            foldText(place.districtName) === districtNeedle ||
            foldText(place.districtName).includes(districtNeedle);
          if (!matchesDistrict) return false;
        }
        if (q.date !== undefined && q.time !== undefined) {
          const ms = Date.parse(`${q.date}T${q.time}:00+07:00`);
          if (!isOpenAt(place.openingHours, ms)) return false;
        } else if (q.date !== undefined) {
          const wd = weekdayOfDayNumber(dayNumberOf(q.date));
          if (place.openingHours[wd].length === 0) return false;
        }
        return true;
      });

      const sortByRelevance = (list: readonly PlaceRecord[]): PlaceRecord[] =>
        [...list].sort((a, b) => {
          const aScore = a.interests.filter((i) => requestedInterests.has(i)).length;
          const bScore = b.interests.filter((i) => requestedInterests.has(i)).length;
          if (aScore !== bScore) return bScore - aScore;
          if (a.priceLevel !== b.priceLevel) return a.priceLevel - b.priceLevel;
          return compareCodePoints(a.id, b.id);
        });

      const sorted = sortByRelevance(matched);
      let stopOptions = firstStopOptions(sorted, context);
      if (Object.keys(args).length > 0 && stopOptions.some((entry) => entry.options.length === 0)) {
        const allChecked = sortByRelevance(
          context.dataset.places.filter(
            (place) => placeStatus(place) === 'checked' && place.openingHours !== null,
          ),
        );
        const fallbackOptions = firstStopOptions(allChecked, context);
        stopOptions = stopOptions.map((entry, idx) =>
          entry.options.length > 0 ? entry : (fallbackOptions[idx] ?? entry),
        );
      }

      const sliced = sorted.slice(0, MAX_SEARCH_RESULTS);
      return {
        ok: true,
        totalMatched: sorted.length,
        places: sliced.map((p) => summarizeSearchPlace(p, context.request, context.dataset)),
        firstStopOptions: stopOptions,
      };
    }

    case 'get_menu': {
      const checked = getMenuArgsSchema.safeParse(args);
      if (!checked.success) {
        return { ok: false, error: checked.error.issues.map((i) => i.message).join('; ') };
      }
      const place = context.catalog.place(checked.data.place);
      if (place === undefined) {
        return { ok: false, error: `Place "${checked.data.place}" not found.` };
      }
      const items = context.dataset.menuOf(place.id).map((m) => ({
        item: m.itemId,
        name: m.name,
        kind: m.kind,
        priceVnd: m.priceVnd,
      }));
      return {
        ok: true,
        place: place.id,
        name: place.name,
        items,
      };
    }

    case 'get_travel_time': {
      const checked = getTravelTimeArgsSchema.safeParse(args);
      if (!checked.success) {
        return { ok: false, error: checked.error.issues.map((i) => i.message).join('; ') };
      }
      const leg = context.catalog.travelTime(checked.data.from, checked.data.to);
      if (leg === null) {
        return {
          ok: false,
          error: `No known travel time from "${checked.data.from}" to "${checked.data.to}".`,
        };
      }
      return {
        ok: true,
        from: checked.data.from,
        to: checked.data.to,
        minutes: leg.minutes,
      };
    }

    case 'get_weather': {
      const checked = getWeatherArgsSchema.safeParse(args);
      if (!checked.success) {
        return { ok: false, error: checked.error.issues.map((i) => i.message).join('; ') };
      }
      const { date, hour } = checked.data;
      if (!inForecastWindow(context.request.asOf, date)) {
        return {
          ok: true,
          date,
          inForecastWindow: false,
          note: 'Outside 7-day forecast window; rain rule does not apply.',
        };
      }
      const day = context.weather.days.get(date);
      if (day === undefined) {
        return { ok: false, error: `No weather data for ${date}.` };
      }
      if (hour !== undefined) {
        const rainPercent = day.rain[hour] ?? null;
        return {
          ok: true,
          date,
          hour,
          holiday: day.holiday,
          rainPercent,
          rainRisk: typeof rainPercent === 'number' && rainPercent > RAIN_LIMIT_PERCENT,
        };
      }
      return {
        ok: true,
        date,
        holiday: day.holiday,
        rainLimitPercent: RAIN_LIMIT_PERCENT,
        rain: day.rain,
      };
    }

    case 'compute_cost': {
      const checked = stopsArgsSchema.safeParse(args);
      if (!checked.success) {
        return { ok: false, error: checked.error.issues.map((i) => i.message).join('; ') };
      }
      const cost = computeEvalCost(checked.data.stops, context.request, context.catalog);
      return {
        ok: cost.complete && cost.issues.length === 0,
        perPersonCost: cost.perPersonCost,
        totalVnd: cost.totalVnd,
        issues: cost.issues,
      };
    }

    case 'validate_plan': {
      const checked = stopsArgsSchema.safeParse(args);
      if (!checked.success) {
        return { ok: false, error: checked.error.issues.map((i) => i.message).join('; ') };
      }
      const res = validateEvalStops(
        checked.data.stops,
        context.request,
        context.catalog,
        context.weather,
      );
      return {
        ok: true,
        valid: res.valid,
        violations: res.violations,
        perPersonCost: res.perPersonCost,
        totalVnd: res.totalVnd,
      };
    }

    default:
      return { ok: false, error: `Unknown tool "${toolName}".` };
  }
}
