import { placeStatus } from '../places/place.js';
import type { PlanCatalog } from '../plans/catalog.js';
import { RAIN_LIMIT_PERCENT } from '../plans/forecast.js';
import { dayNumberOf, weekdayOfDayNumber } from '../plans/time.js';
import { isInsideOpeningHours } from '../plans/validator.js';
import {
  clockToMinutes,
  membersOfRequest,
  type EvalRequest,
  type EvalStop,
} from './types.js';
import { inForecastWindow, type EvalWeatherData } from './weather.js';

export type EvalViolationRule =
  | 'PLACE_NOT_FOUND'
  | 'PLACE_NOT_CANDIDATE'
  | 'ITEM_NOT_FOUND'
  | 'NO_ITEM'
  | 'OUTSIDE_REQUEST'
  | 'CLOSED'
  | 'TRAVEL_TIME'
  | 'RAIN'
  | 'OVER_AMOUNT'
  | 'OVER_CAP'
  | 'OVER_TOTAL'
  | 'EMPTY_DAY'
  | 'SCHEMA';

export interface EvalViolation {
  stop: number | null;
  rule: EvalViolationRule;
  message: string;
}

export interface EvalCostComputation {
  perPersonCost: Record<string, number>;
  totalVnd: number;
  complete: boolean;
  issues: EvalViolation[];
}

export interface EvalValidationResult {
  valid: boolean;
  violations: EvalViolation[];
  perPersonCost: Record<string, number>;
  totalVnd: number;
}

function lowestCapOf(req: EvalRequest): number | null {
  if (req.budget.kind !== 'group') return null;
  const caps = req.budget.members
    .map((m) => m.cap ?? null)
    .filter((c): c is number => c !== null);
  return caps.length > 0 ? Math.min(...caps) : null;
}

/**
 * Computes exact per-person and total costs in integer VND from the dataset menu.
 * Never reads any cost figure produced by a model.
 */
export function computeEvalCost(
  stops: readonly EvalStop[],
  req: EvalRequest,
  catalog: PlanCatalog,
): EvalCostComputation {
  const members = membersOfRequest(req);
  const memberIds = members.map((m) => m.id);
  const memberSet = new Set(memberIds);
  const spent = new Map<string, number>(memberIds.map((id) => [id, 0]));
  const issues: EvalViolation[] = [];
  let complete = true;

  stops.forEach((stop, index) => {
    const stopNumber = index + 1;
    const place = catalog.place(stop.place);
    if (place === undefined) {
      issues.push({
        stop: stopNumber,
        rule: 'PLACE_NOT_FOUND',
        message: `Place "${stop.place}" does not exist in places.json.`,
      });
      complete = false;
      return;
    }

    const chose = new Set<string>();
    for (const entry of stop.items) {
      const who = entry.for ?? memberIds;
      for (const id of who) {
        if (!memberSet.has(id)) {
          issues.push({
            stop: stopNumber,
            rule: 'SCHEMA',
            message: `Item "${entry.item}" names unknown member "${id}".`,
          });
          complete = false;
          continue;
        }
        chose.add(id);
      }

      const menuItem = catalog.menuItem(entry.item);
      if (menuItem === undefined) {
        issues.push({
          stop: stopNumber,
          rule: 'ITEM_NOT_FOUND',
          message: `Menu item "${entry.item}" does not exist.`,
        });
        complete = false;
        continue;
      }
      if (menuItem.placeId !== stop.place) {
        issues.push({
          stop: stopNumber,
          rule: 'ITEM_NOT_FOUND',
          message: `Menu item "${entry.item}" belongs to "${menuItem.placeId}", not "${stop.place}".`,
        });
        complete = false;
        continue;
      }
      const qty = entry.qty ?? 1;
      for (const id of who) {
        if (!memberSet.has(id)) continue;
        spent.set(id, (spent.get(id) ?? 0) + menuItem.priceVnd * qty);
      }
    }

    if (placeStatus(place) === 'checked') {
      for (const id of memberIds) {
        if (!chose.has(id)) {
          issues.push({
            stop: stopNumber,
            rule: 'NO_ITEM',
            message: `Member "${id}" chooses no item at ${stop.place} (${place.name}). Every member must pick at least one menu item (including a 0 VND entry ticket).`,
          });
        }
      }
    }
  });

  const perPersonCost: Record<string, number> = {};
  let totalVnd = 0;
  for (const id of memberIds) {
    const amount = spent.get(id) ?? 0;
    perPersonCost[id] = amount;
    totalVnd += amount;
  }

  return { perPersonCost, totalVnd, complete, issues };
}

/**
 * Validates stops against every rule enforced by `eval.mjs`:
 * - OUTSIDE_REQUEST, PLACE_NOT_FOUND, PLACE_NOT_CANDIDATE, CLOSED, RAIN
 * - ITEM_NOT_FOUND, NO_ITEM
 * - TRAVEL_TIME (including from `startingPoint` at `hours.from` each day)
 * - EMPTY_DAY
 * - OVER_AMOUNT, OVER_CAP (lowest cap binds all members), OVER_TOTAL
 */
export function validateEvalStops(
  stops: readonly EvalStop[],
  req: EvalRequest,
  catalog: PlanCatalog,
  weather: EvalWeatherData,
): EvalValidationResult {
  const fromMin = clockToMinutes(req.hours.from);
  const toMin = clockToMinutes(req.hours.to);
  const dateSet = new Set(req.dates);
  const violations: EvalViolation[] = [];

  const cost = computeEvalCost(stops, req, catalog);
  violations.push(...cost.issues);

  const indexed = stops
    .map((stop, idx) => ({
      stop,
      stopNumber: idx + 1,
      startMin: clockToMinutes(stop.start),
      endMin: clockToMinutes(stop.end),
      place: catalog.place(stop.place),
    }))
    .sort(
      (a, b) =>
        dayNumberOf(a.stop.date) - dayNumberOf(b.stop.date) ||
        a.startMin - b.startMin ||
        a.stopNumber - b.stopNumber,
    );

  for (const entry of indexed) {
    const { stop, stopNumber, startMin, endMin, place } = entry;
    if (!dateSet.has(stop.date)) {
      violations.push({
        stop: stopNumber,
        rule: 'OUTSIDE_REQUEST',
        message: `${stop.date} is not in requested dates (${req.dates.join(', ')}).`,
      });
    } else if (startMin < fromMin || endMin > toMin) {
      violations.push({
        stop: stopNumber,
        rule: 'OUTSIDE_REQUEST',
        message: `Stop ${stop.start}-${stop.end} is outside requested hours ${req.hours.from}-${req.hours.to}.`,
      });
    }

    if (place === undefined) continue;

    if (placeStatus(place) !== 'checked') {
      violations.push({
        stop: stopNumber,
        rule: 'PLACE_NOT_CANDIDATE',
        message: `Place ${stop.place} (${place.name}) cannot be a candidate (missing hours or menu).`,
      });
    }

    if (place.openingHours !== null) {
      const dayStart = dayNumberOf(stop.date) * 1440;
      const fits = isInsideOpeningHours(
        place.openingHours,
        dayStart + startMin,
        dayStart + endMin,
      );
      if (!fits) {
        const wd = weekdayOfDayNumber(dayNumberOf(stop.date));
        const intervals = place.openingHours[wd];
        const detail =
          intervals.length === 0
            ? `closed on ${wd}`
            : `open ${intervals.map((iv) => `${iv.open}-${iv.close}`).join(', ')} on ${wd}`;
        violations.push({
          stop: stopNumber,
          rule: 'CLOSED',
          message: `${stop.place} (${place.name}) at ${stop.date} ${stop.start}-${stop.end}: ${detail}.`,
        });
      }
    }

    if (place.setting === 'outdoor' && inForecastWindow(req.asOf, stop.date)) {
      const rain = weather.days.get(stop.date)?.rain;
      if (rain !== undefined) {
        const wetHours: string[] = [];
        for (let h = Math.floor(startMin / 60); h < Math.ceil(endMin / 60); h++) {
          const prob = rain[h];
          if (typeof prob === 'number' && prob > RAIN_LIMIT_PERCENT) {
            wetHours.push(`${h}:00 (${prob}%)`);
          }
        }
        if (wetHours.length > 0) {
          violations.push({
            stop: stopNumber,
            rule: 'RAIN',
            message: `${stop.place} (${place.name}) is outdoor and rain > ${RAIN_LIMIT_PERCENT}% at ${wetHours.join(', ')}.`,
          });
        }
      }
    }
  }

  // Travel time check per date, starting from req.startingPoint at req.hours.from.
  const datesInStops = new Set(indexed.map((e) => e.stop.date));
  for (const date of datesInStops) {
    let prevNode: string | null = req.startingPoint;
    let prevEnd = fromMin;
    let prevLabel = `startingPoint ${req.startingPoint}`;
    let first = true;

    for (const entry of indexed.filter((e) => e.stop.date === date)) {
      if (entry.place === undefined) {
        prevNode = null;
        first = false;
        continue;
      }
      if (prevNode !== null && !(first && entry.startMin < fromMin)) {
        const leg = catalog.travelTime(prevNode, entry.stop.place);
        const gap = entry.startMin - prevEnd;
        if (leg === null) {
          violations.push({
            stop: entry.stopNumber,
            rule: 'TRAVEL_TIME',
            message: `No travel time from ${prevLabel} to ${entry.stop.place}.`,
          });
        } else if (gap < 0) {
          violations.push({
            stop: entry.stopNumber,
            rule: 'TRAVEL_TIME',
            message: `Stop ${entry.stopNumber} (${entry.stop.place}) starts ${-gap} min before ${prevLabel} ends.`,
          });
        } else if (leg.minutes > gap) {
          violations.push({
            stop: entry.stopNumber,
            rule: 'TRAVEL_TIME',
            message: `Need ${leg.minutes} min from ${prevLabel} to ${entry.stop.place}, but gap is ${gap} min.`,
          });
        }
      }
      prevNode = entry.stop.place;
      prevEnd = entry.endMin;
      prevLabel = `stop ${entry.stopNumber} (${entry.stop.place})`;
      first = false;
    }
  }

  for (const date of req.dates) {
    const count = indexed.filter((e) => e.stop.date === date).length;
    if (count === 0) {
      violations.push({
        stop: null,
        rule: 'EMPTY_DAY',
        message: `Requested date ${date} has 0 stops; at least 1 stop is required.`,
      });
    }
  }

  if (req.budget.kind === 'individual') {
    const spent = cost.perPersonCost.me ?? 0;
    if (spent > req.budget.amount) {
      violations.push({
        stop: null,
        rule: 'OVER_AMOUNT',
        message: `Member me spends ${spent} VND, over individual budget ${req.budget.amount} VND.`,
      });
    }
  } else {
    const lowest = lowestCapOf(req);
    if (lowest !== null) {
      for (const m of req.budget.members) {
        const spent = cost.perPersonCost[m.id] ?? 0;
        if (spent > lowest) {
          violations.push({
            stop: null,
            rule: 'OVER_CAP',
            message: `Member ${m.id} spends ${spent} VND, over the lowest group cap ${lowest} VND.`,
          });
        }
      }
    }
    if (cost.totalVnd > req.budget.total) {
      violations.push({
        stop: null,
        rule: 'OVER_TOTAL',
        message: `Group spends ${cost.totalVnd} VND, over group total ${req.budget.total} VND.`,
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    perPersonCost: cost.perPersonCost,
    totalVnd: cost.totalVnd,
  };
}
