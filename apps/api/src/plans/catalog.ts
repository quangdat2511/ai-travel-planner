import type { Dataset, MenuItem, TravelTime } from '../data/dataset.js';
import type { PlaceRecord } from '../places/place.js';

// The read-only view of the shared dataset that the plan module needs. The validator and
// `compute_cost` take this interface, not the dataset loader, so a test can use a small fake and
// the backend can use the one dataset loaded at start.
export interface PlanCatalog {
  /** The place, or `undefined` when no place has this id. */
  place(placeId: string): PlaceRecord | undefined;
  /** The menu item, or `undefined` when no item has this id. */
  menuItem(itemId: string): MenuItem | undefined;
  /** The motorbike trip, or `null` for an id that the matrix does not cover. */
  travelTime(fromPlaceId: string, toPlaceId: string): TravelTime | null;
}

/** Builds the lookup tables once, from the dataset that the server loaded at start. */
export function catalogOf(dataset: Dataset): PlanCatalog {
  const places = new Map<string, PlaceRecord>();
  const items = new Map<string, MenuItem>();
  for (const place of dataset.places) {
    places.set(place.id, place);
    for (const item of dataset.menuOf(place.id)) {
      items.set(item.itemId, item);
    }
  }
  return {
    place: (placeId) => places.get(placeId),
    menuItem: (itemId) => items.get(itemId),
    travelTime: dataset.travelTime,
  };
}
