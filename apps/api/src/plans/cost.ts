import type { Plan } from './schedule.js';
import { stopPath } from './schedule.js';
import { memberIdsOf, readSpendingLimits, type SpendingLimits } from './spending.js';
import type { PlanCatalog } from './catalog.js';

// The cost of a plan, from the menu of the shared dataset. The ticket price of a place is one of
// its menu items, so this module never adds `ticketPriceVnd`: the visit costs the items that the
// members chose and nothing else (data/README.md, "Lưu ý khi tính tiền").
//
// Every price is an integer number of dong. Nothing in a plan holds money: a plan names items,
// and this code turns them into a cost. So a model cannot lower a total by writing one.

export type ReferenceCode =
  'unknown-place' | 'unknown-item' | 'item-wrong-place' | 'unknown-member';

export interface ReferenceIssue {
  code: ReferenceCode;
  /** A path such as `days.0.stops.1.placeId`. */
  path: string;
  dayIndex: number;
  stopIndex: number;
  placeId: string;
  itemId?: string;
  memberId?: string;
  message: string;
}

export interface MemberCost {
  memberId: string;
  totalVnd: number;
}

export interface StopCost {
  dayIndex: number;
  stopIndex: number;
  date: string;
  placeId: string;
  /** Every member, including one who chose nothing at this stop. */
  perMember: readonly MemberCost[];
  totalVnd: number;
}

export interface CostBreakdown {
  /** Every member of the plan, including one who chose nothing. */
  perMember: readonly MemberCost[];
  totalVnd: number;
  stops: readonly StopCost[];
}

export type CostResult =
  { ok: true; cost: CostBreakdown } | { ok: false; issues: readonly ReferenceIssue[] };

export class PlanCostError extends Error {
  override readonly name = 'PlanCostError';
}

/**
 * Checks that every place, menu item and member of a plan exists, and that each item belongs to
 * its stop's place. The validator (V1) and `compute_cost` share this check, so the two can never
 * disagree about what a plan references.
 */
export function checkReferences(
  plan: Plan,
  catalog: PlanCatalog,
  members: ReadonlySet<string>,
): readonly ReferenceIssue[] {
  const issues: ReferenceIssue[] = [];
  plan.days.forEach((day, dayIndex) => {
    day.stops.forEach((stop, stopIndex) => {
      const path = stopPath(dayIndex, stopIndex);
      const place = catalog.place(stop.placeId);
      if (place === undefined) {
        issues.push({
          code: 'unknown-place',
          path: `${path}.placeId`,
          dayIndex,
          stopIndex,
          placeId: stop.placeId,
          message: `place ${stop.placeId} does not exist`,
        });
        return;
      }
      stop.items.forEach((item, itemIndex) => {
        if (!members.has(item.memberId)) {
          issues.push({
            code: 'unknown-member',
            path: `${path}.items[${itemIndex}].memberId`,
            dayIndex,
            stopIndex,
            placeId: stop.placeId,
            itemId: item.itemId,
            memberId: item.memberId,
            message: `member ${item.memberId} is not a member of this plan`,
          });
        }
        const menuItem = catalog.menuItem(item.itemId);
        if (menuItem === undefined) {
          issues.push({
            code: 'unknown-item',
            path: `${path}.items[${itemIndex}].itemId`,
            dayIndex,
            stopIndex,
            placeId: stop.placeId,
            itemId: item.itemId,
            message: `item ${item.itemId} does not exist`,
          });
          return;
        }
        if (menuItem.placeId !== stop.placeId) {
          issues.push({
            code: 'item-wrong-place',
            path: `${path}.items[${itemIndex}].itemId`,
            dayIndex,
            stopIndex,
            placeId: stop.placeId,
            itemId: item.itemId,
            message: `item ${item.itemId} is on the menu of ${menuItem.placeId}, not of ${stop.placeId}`,
          });
        }
      });
    });
  });
  return issues;
}

/** Adds two whole dong and refuses a result that JavaScript can no longer hold exactly. */
function addVnd(left: number, right: number): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) {
    throw new PlanCostError('the total cost is too large to hold as an integer number of dong');
  }
  return sum;
}

/**
 * Sums the chosen menu items for each member and for the whole group. A menu item chosen twice
 * counts twice, so a plan can hold two drinks without a quantity field. The function never throws
 * on a bad reference: it returns `ok: false` with every issue, which a tool turns into an error
 * that the model can repair. It throws only when the caller passes invalid limits, which is a bug
 * of the backend, not of the model.
 */
export function computeCost(
  plan: Plan,
  catalog: PlanCatalog,
  spending: SpendingLimits,
): CostResult {
  const limits = readSpendingLimits(spending);
  const members = memberIdsOf(limits);
  const memberSet = new Set(members);
  const issues = checkReferences(plan, catalog, memberSet);
  if (issues.length > 0) return { ok: false, issues };

  const memberTotals = new Map<string, number>(members.map((memberId) => [memberId, 0]));
  const stops: StopCost[] = [];
  let totalVnd = 0;

  for (const [dayIndex, day] of plan.days.entries()) {
    for (const [stopIndex, stop] of day.stops.entries()) {
      const atStop = new Map<string, number>(members.map((memberId) => [memberId, 0]));
      let stopTotal = 0;
      for (const item of stop.items) {
        const menuItem = catalog.menuItem(item.itemId);
        if (menuItem === undefined) {
          throw new PlanCostError(`item ${item.itemId} passed checkReferences but is missing`);
        }
        const price = menuItem.priceVnd;
        atStop.set(item.memberId, addVnd(atStop.get(item.memberId) ?? 0, price));
        stopTotal = addVnd(stopTotal, price);
      }
      for (const memberId of members) {
        memberTotals.set(
          memberId,
          addVnd(memberTotals.get(memberId) ?? 0, atStop.get(memberId) ?? 0),
        );
      }
      totalVnd = addVnd(totalVnd, stopTotal);
      stops.push({
        dayIndex,
        stopIndex,
        date: day.date,
        placeId: stop.placeId,
        perMember: members.map((memberId) => ({ memberId, totalVnd: atStop.get(memberId) ?? 0 })),
        totalVnd: stopTotal,
      });
    }
  }

  return {
    ok: true,
    cost: {
      perMember: members.map((memberId) => ({
        memberId,
        totalVnd: memberTotals.get(memberId) ?? 0,
      })),
      totalVnd,
      stops,
    },
  };
}
