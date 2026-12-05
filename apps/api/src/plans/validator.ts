import type { PlaceRecord, WeeklyHours } from '../places/place.js';
import type { PlanCatalog } from './catalog.js';
import {
  checkReferences,
  computeCost,
  PlanCostError,
  type ReferenceIssue,
  type StopCost,
} from './cost.js';
import { RAIN_LIMIT_PERCENT, type Forecast } from './forecast.js';
import type { Plan, PlanStop } from './schedule.js';
import { stopPath } from './schedule.js';
import {
  lowestCapVnd,
  memberIdsOf,
  readSpendingLimits,
  totalLimitVnd,
  type SpendingLimits,
} from './spending.js';
import {
  dateAndHourOf,
  intervalSpan,
  MINUTES_PER_DAY,
  stopEndMinute,
  stopStartMinute,
  weekdayOfDayNumber,
} from './time.js';

// The five checks of section 3 of the brief, on a schedule that the user may have edited by hand.
// The backend runs this at Save, after the schema check, and the agent runs it through the
// `validate_plan` tool. Every violation names its rule and the stop that it comes from, so the
// Save response can tell the user which rule refused the plan.
//
// The checks run in the order of the brief. V1 comes first, because the other checks would read
// data that does not exist. A plan that breaks V1 gets only the V1 violations, so the model can
// repair those before it tries the rest.

export type Rule = 'V1' | 'V2' | 'V3' | 'V4' | 'V5';

export type ViolationCode =
  | 'unknown-place'
  | 'unknown-item'
  | 'item-wrong-place'
  | 'unknown-member'
  | 'outside-opening-hours'
  | 'travel-time-too-short'
  | 'travel-time-unknown'
  | 'over-budget'
  | 'over-member-cap'
  | 'over-group-total'
  | 'rain-risk';

export interface Violation {
  rule: Rule;
  code: ViolationCode;
  /** One English sentence that names the rule, the stop and the reason. */
  message: string;
  /** A path such as `days.0.stops.1.placeId`. */
  path: string;
  /** Index in `plan.days`, from 0. */
  dayIndex: number;
  /** Index in `plan.days[dayIndex].stops`, from 0. */
  stopIndex: number;
  placeId: string;
  itemId?: string;
  memberId?: string;
}

export interface ValidationContext {
  catalog: PlanCatalog;
  /** The limits that the backend read from the session, the group and the user's request. */
  spending: SpendingLimits;
  /** The 7-day forecast, or `null` when the backend has none. */
  forecast: Forecast | null;
}

export interface ValidationResult {
  ok: boolean;
  violations: readonly Violation[];
}

interface TimedStop {
  dayIndex: number;
  stopIndex: number;
  date: string;
  place: PlaceRecord;
  stop: PlanStop;
  start: number;
  end: number;
}

/**
 * Runs V1 to V5. An empty `violations` list means that the plan may be saved. The function is pure:
 * it reads no clock and no file, and it never reads money from the plan.
 */
export function validatePlan(plan: Plan, context: ValidationContext): ValidationResult {
  const limits = readSpendingLimits(context.spending);
  const members = memberIdsOf(limits);
  const memberSet = new Set(members);

  const referenceIssues = checkReferences(plan, context.catalog, memberSet);
  if (referenceIssues.length > 0) {
    return { ok: false, violations: referenceIssues.map(referenceViolation) };
  }

  const timed: TimedStop[] = [];
  plan.days.forEach((day, dayIndex) => {
    day.stops.forEach((stop, stopIndex) => {
      const place = context.catalog.place(stop.placeId);
      if (place === undefined) {
        throw new PlanCostError(`place ${stop.placeId} passed V1 but is missing`);
      }
      timed.push({
        dayIndex,
        stopIndex,
        date: day.date,
        place,
        stop,
        start: stopStartMinute(day.date, stop.arrive),
        end: stopEndMinute(day.date, stop.arrive, stop.leave),
      });
    });
  });

  const violations: Violation[] = [];
  violations.push(...openingHoursViolations(timed));
  violations.push(...travelTimeViolations(timed, context.catalog));
  violations.push(...spendingViolations(plan, context.catalog, limits));
  violations.push(...rainViolations(timed, context.forecast));
  return { ok: violations.length === 0, violations };
}

/**
 * V2: every minute of a stop is inside the opening hours of its place. The hours of one day can
 * have several intervals, such as a museum that closes for lunch, and an interval can run past
 * midnight (`17:00` to `02:00`). Contiguous intervals of neighbouring days join, so a place that
 * is open `00:00` to `24:00` every day accepts a stop from `23:30` to `00:30`, while a gap between
 * Monday's close and Tuesday's open still refuses it. `end <= close` is allowed: a visitor may
 * leave at closing time. `hours === null` means that nobody checked the hours, so no stop can be
 * inside them.
 */
export function isInsideOpeningHours(
  hours: WeeklyHours | null,
  start: number,
  end: number,
): boolean {
  if (hours === null || end <= start) return false;
  const firstDay = Math.floor(start / MINUTES_PER_DAY) - 1;
  const lastDay = Math.floor((end - 1) / MINUTES_PER_DAY);
  const spans: { open: number; close: number }[] = [];
  for (let day = firstDay; day <= lastDay; day++) {
    for (const interval of hours[weekdayOfDayNumber(day)]) {
      spans.push(intervalSpan(day, interval));
    }
  }
  spans.sort((left, right) => left.open - right.open);
  let coveredUntil = start;
  for (const span of spans) {
    if (span.close <= coveredUntil) continue;
    if (span.open > coveredUntil) return false;
    coveredUntil = span.close;
    if (coveredUntil >= end) return true;
  }
  return false;
}

function openingHoursViolations(stops: readonly TimedStop[]): Violation[] {
  const violations: Violation[] = [];
  for (const stop of stops) {
    if (isInsideOpeningHours(stop.place.openingHours, stop.start, stop.end)) continue;
    const hours =
      stop.place.openingHours === null
        ? 'has no opening hours'
        : `is not open from ${stop.stop.arrive} to ${stop.stop.leave}`;
    violations.push({
      rule: 'V2',
      code: 'outside-opening-hours',
      message: `${stop.place.name} (${stop.place.id}) ${hours} on ${stop.date} at ${stopPath(stop.dayIndex, stop.stopIndex)}.`,
      path: `${stopPath(stop.dayIndex, stop.stopIndex)}.arrive`,
      dayIndex: stop.dayIndex,
      stopIndex: stop.stopIndex,
      placeId: stop.place.id,
    });
  }
  return violations;
}

/** V3: the gap between two stops in time order fits the motorbike time of the matrix. */
function travelTimeViolations(stops: readonly TimedStop[], catalog: PlanCatalog): Violation[] {
  const ordered = [...stops].sort(
    (left, right) =>
      left.start - right.start ||
      left.dayIndex - right.dayIndex ||
      left.stopIndex - right.stopIndex,
  );
  const violations: Violation[] = [];
  for (let index = 1; index < ordered.length; index++) {
    const previous = ordered[index - 1];
    const next = ordered[index];
    if (previous === undefined || next === undefined) continue;
    const gap = next.start - previous.end;
    const travel = catalog.travelTime(previous.place.id, next.place.id);
    const path = `${stopPath(next.dayIndex, next.stopIndex)}.arrive`;
    if (travel === null) {
      violations.push({
        rule: 'V3',
        code: 'travel-time-unknown',
        message: `The travel time from ${previous.place.id} to ${next.place.id} is not in the matrix (${path}).`,
        path,
        dayIndex: next.dayIndex,
        stopIndex: next.stopIndex,
        placeId: next.place.id,
      });
      continue;
    }
    if (gap < travel.minutes) {
      violations.push({
        rule: 'V3',
        code: 'travel-time-too-short',
        message: `The trip from ${previous.place.name} to ${next.place.name} needs ${travel.minutes} minutes by motorbike, but the gap is ${gap} minutes (${path}).`,
        path,
        dayIndex: next.dayIndex,
        stopIndex: next.stopIndex,
        placeId: next.place.id,
      });
    }
  }
  return violations;
}

/** The stop at which a running total first passes a limit, for the message of a V4 violation. */
function stopWhereOver(
  costStops: readonly StopCost[],
  limit: number,
  amountAt: (stop: StopCost) => number,
): StopCost {
  let running = 0;
  for (const stop of costStops) {
    running += amountAt(stop);
    if (running > limit) return stop;
  }
  const first = costStops[0];
  if (first === undefined) {
    throw new PlanCostError('a plan passed the schema but has no stop to report for V4');
  }
  return first;
}

/**
 * V4: spending. A solo traveler stays inside their one amount. In a group, every member stays
 * inside the lowest cap that a member set (PA#3 rubric, criterion 4), and the whole group stays
 * inside its total. A member who set no cap is still checked against the lowest cap, because the
 * rubric says every member and not only the ones with a cap.
 */
function spendingViolations(
  plan: Plan,
  catalog: PlanCatalog,
  spending: SpendingLimits,
): Violation[] {
  const cost = computeCost(plan, catalog, spending);
  if (!cost.ok) {
    // V1 already passed, so this can only happen if the catalog changed between the two calls.
    throw new PlanCostError('a plan passed V1 but computeCost refused its references');
  }
  const perMember = new Map(
    cost.cost.perMember.map((member) => [member.memberId, member.totalVnd]),
  );
  const violations: Violation[] = [];
  const related = (stop: StopCost): { dayIndex: number; stopIndex: number; placeId: string } => ({
    dayIndex: stop.dayIndex,
    stopIndex: stop.stopIndex,
    placeId: stop.placeId,
  });

  if (spending.kind === 'solo') {
    const spent = perMember.get(spending.memberId) ?? 0;
    if (spent > spending.budgetVnd) {
      const stop = stopWhereOver(cost.cost.stops, spending.budgetVnd, (each) => {
        const member = each.perMember.find((entry) => entry.memberId === spending.memberId);
        return member?.totalVnd ?? 0;
      });
      violations.push({
        rule: 'V4',
        code: 'over-budget',
        message: `The traveler spends ${spent} dong, above the budget of ${spending.budgetVnd} dong (${stopPath(stop.dayIndex, stop.stopIndex)}).`,
        path: `${stopPath(stop.dayIndex, stop.stopIndex)}.items`,
        ...related(stop),
        memberId: spending.memberId,
      });
    }
    return violations;
  }

  const lowest = lowestCapVnd(spending);
  if (lowest !== null) {
    for (const memberId of memberIdsOf(spending)) {
      const spent = perMember.get(memberId) ?? 0;
      if (spent <= lowest) continue;
      const stop = stopWhereOver(cost.cost.stops, lowest, (each) => {
        const member = each.perMember.find((entry) => entry.memberId === memberId);
        return member?.totalVnd ?? 0;
      });
      violations.push({
        rule: 'V4',
        code: 'over-member-cap',
        message: `${memberId} spends ${spent} dong, above the lowest cap in the group of ${lowest} dong (${stopPath(stop.dayIndex, stop.stopIndex)}).`,
        path: `${stopPath(stop.dayIndex, stop.stopIndex)}.items`,
        ...related(stop),
        memberId,
      });
    }
  }

  const total = cost.cost.totalVnd;
  const limit = totalLimitVnd(spending);
  if (limit !== null && total > limit) {
    const stop = stopWhereOver(cost.cost.stops, limit, (each) => each.totalVnd);
    violations.push({
      rule: 'V4',
      code: 'over-group-total',
      message: `The group spends ${total} dong, above its total of ${limit} dong (${stopPath(stop.dayIndex, stop.stopIndex)}).`,
      path: `${stopPath(stop.dayIndex, stop.stopIndex)}.items`,
      ...related(stop),
    });
  }
  return violations;
}

/**
 * V5: no outdoor stop in an hour with a chance of rain above 60%. The check reads every hour that
 * the stop touches, including an hour on the next day for a stop after midnight. An hour outside
 * the forecast is not a violation: the validator cannot say anything about it.
 */
function rainViolations(stops: readonly TimedStop[], forecast: Forecast | null): Violation[] {
  if (forecast === null) return [];
  const violations: Violation[] = [];
  for (const stop of stops) {
    if (stop.place.setting !== 'outdoor') continue;
    const firstHour = Math.floor(stop.start / 60);
    const lastHour = Math.floor((stop.end - 1) / 60);
    for (let hour = firstHour; hour <= lastHour; hour++) {
      const probability = forecast.rainPercentByHour.get(hour);
      if (typeof probability !== 'number' || probability <= RAIN_LIMIT_PERCENT) continue;
      const at = dateAndHourOf(hour);
      violations.push({
        rule: 'V5',
        code: 'rain-risk',
        message: `${stop.place.name} (${stop.place.id}) is outdoors, and ${probability}% rain is forecast at ${String(at.hour).padStart(2, '0')}:00 on ${at.date} (${stopPath(stop.dayIndex, stop.stopIndex)}).`,
        path: `${stopPath(stop.dayIndex, stop.stopIndex)}.arrive`,
        dayIndex: stop.dayIndex,
        stopIndex: stop.stopIndex,
        placeId: stop.place.id,
      });
      break;
    }
  }
  return violations;
}

function referenceViolation(issue: ReferenceIssue): Violation {
  const violation: Violation = {
    rule: 'V1',
    code: issue.code,
    message: `${stopPath(issue.dayIndex, issue.stopIndex)}: ${issue.message}.`,
    path: issue.path,
    dayIndex: issue.dayIndex,
    stopIndex: issue.stopIndex,
    placeId: issue.placeId,
  };
  if (issue.itemId !== undefined) violation.itemId = issue.itemId;
  if (issue.memberId !== undefined) violation.memberId = issue.memberId;
  return violation;
}
