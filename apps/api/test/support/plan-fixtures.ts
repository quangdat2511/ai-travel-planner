import { fileURLToPath } from 'node:url';
import { loadDataset, type MenuItem } from '../../src/data/dataset.js';
import { catalogOf, type PlanCatalog } from '../../src/plans/catalog.js';
import type { PlaceRecord, WeeklyHours } from '../../src/places/place.js';
import { parsePlan, type Plan, type PlanItem } from '../../src/plans/schedule.js';
import type { SpendingLimits } from '../../src/plans/spending.js';

export const DATA_DIR = fileURLToPath(new URL('../../../../data/', import.meta.url));

/** Parses a literal test plan, and fails the test with the schema issues when it is wrong. */
export function planOf(value: unknown): Plan {
  const result = parsePlan(value);
  if (!result.ok) {
    throw new Error(
      `invalid test plan: ${result.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`,
    );
  }
  return result.plan;
}

/** One selected menu item, for a member. */
export function item(memberId: string, itemId: string): PlanItem {
  return { memberId, itemId };
}

export function solo(memberId: string, budgetVnd: number): SpendingLimits {
  return { kind: 'solo', memberId, budgetVnd };
}

export function group(
  totalVnd: number | null,
  capsVnd: Record<string, number | null>,
): SpendingLimits {
  return { kind: 'group', totalVnd, capsVnd };
}

/** A plan with one stop, on Monday 2026-12-07 unless the test passes another date. */
export function oneStopPlan(
  placeId: string,
  arrive: string,
  leave: string,
  items: PlanItem[] = [],
  date = '2026-12-07',
): Plan {
  return planOf({ days: [{ date, stops: [{ placeId, arrive, leave, items }] }] });
}

/** A copy of a place with other opening hours, for the overnight cases of V2. */
export function placeWithHours(place: PlaceRecord, openingHours: WeeklyHours | null): PlaceRecord {
  return { ...place, openingHours };
}

/**
 * A catalog of a few places, for a case that the shared dataset does not hold, such as a place
 * that stays open after midnight. Every pair of these places is `travelMinutes` apart.
 */
export function catalogOfPlaces(
  places: readonly PlaceRecord[],
  items: readonly MenuItem[] = [],
  travelMinutes = 0,
): PlanCatalog {
  const placesById = new Map(places.map((place) => [place.id, place]));
  const itemsById = new Map(items.map((menuItem) => [menuItem.itemId, menuItem]));
  return {
    place: (placeId) => placesById.get(placeId),
    menuItem: (itemId) => itemsById.get(itemId),
    travelTime: (fromPlaceId, toPlaceId) =>
      placesById.has(fromPlaceId) && placesById.has(toPlaceId)
        ? { minutes: travelMinutes, distanceM: 0 }
        : null,
  };
}

let realCatalog: PlanCatalog | null = null;

/** The catalog of the class dataset, loaded once for a test file. */
export async function catalog(): Promise<PlanCatalog> {
  realCatalog ??= catalogOf(await loadDataset(DATA_DIR));
  return realCatalog;
}
