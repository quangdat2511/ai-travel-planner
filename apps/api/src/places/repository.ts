import type { PlaceRecord } from './place.js';

// The server fills this repository from the shared dataset (src/data/dataset.ts).

export interface PlaceRepository {
  list(): Promise<readonly PlaceRecord[]>;
}

export class InMemoryPlaceRepository implements PlaceRepository {
  readonly #places = new Map<string, PlaceRecord>();

  constructor(places: readonly PlaceRecord[] = []) {
    for (const place of places) this.put(place);
  }

  list(): Promise<readonly PlaceRecord[]> {
    return Promise.resolve([...this.#places.values()]);
  }

  put(place: PlaceRecord): void {
    this.#places.set(place.id, place);
  }

  remove(id: string): void {
    this.#places.delete(id);
  }
}
