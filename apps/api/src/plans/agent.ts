import type { Weekday } from '../places/catalog.js';
import type { PlaceRecord } from '../places/place.js';
import type { PlaceRepository } from '../places/repository.js';
import type { PlanCatalog } from './catalog.js';
import type { Forecast } from './forecast.js';
import type { Plan, PlanStop } from './schedule.js';
import type { SpendingLimits } from './spending.js';
import { dayNumberOf, weekdayOfDayNumber } from './time.js';

// Interface for the planning agent (#13). Until #13 lands, FakePlanAgent provides deterministic
// proposals and schedules for API development and contract testing.

export interface ProposedPlace {
  placeId: string;
  reason: string;
}

export interface TripWindow {
  id: string;
  groupId: string;
  title: string;
  startDate: string;
  endDate: string;
}

export interface ProposePlacesInput {
  trip: TripWindow;
  prompt: string | null;
  memberInterests: readonly string[];
  catalog: PlanCatalog;
}

export interface ProposePlacesOutput {
  places: readonly ProposedPlace[];
  dayFrame: string | null;
  warnings: readonly string[];
}

export interface BuildScheduleInput {
  trip: TripWindow;
  prompt: string | null;
  keptPlaceIds: readonly string[];
  pinnedPlaceIds: readonly string[];
  removedPlaceIds: readonly string[];
  spending: SpendingLimits;
  catalog: PlanCatalog;
  forecast: Forecast | null;
}

export interface BuildScheduleOutput {
  schedule: Plan;
  warnings: readonly string[];
}

export interface PlanAgent {
  proposePlaces(input: ProposePlacesInput): Promise<ProposePlacesOutput>;
  buildSchedule(input: BuildScheduleInput): Promise<BuildScheduleOutput>;
}

export class FakePlanAgent implements PlanAgent {
  constructor(private readonly places: PlaceRepository) {}

  async proposePlaces(input: ProposePlacesInput): Promise<ProposePlacesOutput> {
    const all = await this.places.list();
    const candidates = all.filter((p) => p.openingHours !== null && p.menuItemCount > 0);
    const interestSet = new Set(input.memberInterests);
    const scored = [...candidates].sort((a, b) => {
      const aMatch = a.interests.some((i) => interestSet.has(i)) ? 1 : 0;
      const bMatch = b.interests.some((i) => interestSet.has(i)) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const chosen = scored.slice(0, 10);
    return {
      places: chosen.map((p) => ({
        placeId: p.id,
        reason: input.prompt
          ? `Fits "${input.prompt}" (${p.typeName})`
          : `Recommended ${p.typeName} in ${p.districtName}`,
      })),
      dayFrame: 'Morning sightseeing, afternoon cafe, evening local food',
      warnings: [],
    };
  }

  buildSchedule(input: BuildScheduleInput): Promise<BuildScheduleOutput> {
    const removed = new Set(input.removedPlaceIds);
    const pinned = input.pinnedPlaceIds.filter((id) => !removed.has(id));
    const pinnedSet = new Set(pinned);
    const others = input.keptPlaceIds.filter((id) => !removed.has(id) && !pinnedSet.has(id));
    const orderedIds = [...pinned, ...others].slice(0, SLOT_HOURS.length);

    const date = input.trip.startDate;
    const weekday = weekdayOfDayNumber(dayNumberOf(date));
    const stops: PlanStop[] = [];

    orderedIds.forEach((placeId, index) => {
      const place = input.catalog.place(placeId);
      const slot = pickSlotForPlace(place, weekday, index);
      stops.push({
        placeId,
        arrive: slot.arrive,
        leave: slot.leave,
        items: [],
      });
    });

    return Promise.resolve({
      schedule: {
        days: [{ date, stops }],
      },
      warnings: [],
    });
  }
}

const SLOT_HOURS: readonly { arrive: string; leave: string }[] = [
  { arrive: '09:00', leave: '10:00' },
  { arrive: '11:00', leave: '12:00' },
  { arrive: '14:30', leave: '15:30' },
  { arrive: '18:00', leave: '19:00' },
];

function pickSlotForPlace(
  place: PlaceRecord | undefined,
  weekday: Weekday,
  index: number,
): { arrive: string; leave: string } {
  const defaultSlot = SLOT_HOURS[index % SLOT_HOURS.length] ?? { arrive: '09:00', leave: '10:00' };
  if (place?.openingHours == null) return defaultSlot;
  const intervals = place.openingHours[weekday];
  if (intervals.length === 0) return defaultSlot;
  for (const slot of SLOT_HOURS.slice(index)) {
    if (intervals.some((iv) => slot.arrive >= iv.open && slot.leave <= iv.close)) {
      return slot;
    }
  }
  return defaultSlot;
}
