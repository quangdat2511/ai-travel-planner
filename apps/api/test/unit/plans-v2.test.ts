import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import type { WeeklyHours } from '../../src/places/place.js';
import {
  catalog,
  catalogOfPlaces,
  oneStopPlan,
  placeWithHours,
  planOf,
  solo,
} from '../support/plan-fixtures.js';
import { onlyViolation, validateWith } from '../support/validator-fixtures.js';

let real: PlanCatalog;

beforeEach(async () => {
  real = await catalog();
});

const ALL_DAYS_OVERNIGHT: WeeklyHours = {
  mon: [{ open: '17:00', close: '02:00' }],
  tue: [{ open: '17:00', close: '02:00' }],
  wed: [{ open: '17:00', close: '02:00' }],
  thu: [{ open: '17:00', close: '02:00' }],
  fri: [{ open: '17:00', close: '02:00' }],
  sat: [{ open: '17:00', close: '02:00' }],
  sun: [{ open: '17:00', close: '02:00' }],
};

describe('V2: every stop is within opening hours', () => {
  it('refuses a place on its closed weekday', () => {
    // p002 closes on Monday. 2026-12-07 is a Monday.
    const result = validateWith(oneStopPlan('p002', '10:00', '11:00'), solo('an', 0), real);
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V2',
      code: 'outside-opening-hours',
      dayIndex: 0,
      stopIndex: 0,
      placeId: 'p002',
    });
    expect(violation.message).toContain('2026-12-07');
  });

  it('refuses a visit that crosses the lunch break of a place with two intervals', () => {
    const plan = planOf({
      days: [
        {
          date: '2026-12-08', // Tuesday
          stops: [{ placeId: 'p002', arrive: '11:00', leave: '13:30', items: [] }],
        },
      ],
    });
    const result = validateWith(plan, solo('an', 0), real);
    expect(onlyViolation(result.violations)).toMatchObject({
      rule: 'V2',
      code: 'outside-opening-hours',
      placeId: 'p002',
    });
  });

  it('accepts each interval of the day, including leaving exactly at closing time', () => {
    const morning = planOf({
      days: [
        {
          date: '2026-12-08',
          stops: [{ placeId: 'p002', arrive: '10:00', leave: '11:30', items: [] }],
        },
      ],
    });
    const afternoon = planOf({
      days: [
        {
          date: '2026-12-08',
          stops: [{ placeId: 'p002', arrive: '13:00', leave: '16:00', items: [] }],
        },
      ],
    });
    expect(validateWith(morning, solo('an', 0), real).violations).toEqual([]);
    expect(validateWith(afternoon, solo('an', 0), real).violations).toEqual([]);
  });

  it('accepts a stop across midnight inside an overnight interval', () => {
    const place = real.place('p001');
    if (place === undefined) throw new Error('p001 is in the dataset');
    const overnight = catalogOfPlaces([placeWithHours(place, ALL_DAYS_OVERNIGHT)]);
    const result = validateWith(oneStopPlan('p001', '22:00', '01:30'), solo('an', 0), overnight);
    expect(result).toEqual({ ok: true, violations: [] });
  });

  it('refuses a stop after an overnight interval has closed', () => {
    const place = real.place('p001');
    if (place === undefined) throw new Error('p001 is in the dataset');
    const overnight = catalogOfPlaces([placeWithHours(place, ALL_DAYS_OVERNIGHT)]);
    const result = validateWith(oneStopPlan('p001', '03:00', '04:00'), solo('an', 0), overnight);
    expect(onlyViolation(result.violations).code).toBe('outside-opening-hours');
  });

  it('joins neighbouring days that are open without a gap', () => {
    // p016 is open 00:00 to 24:00 every day, so 23:30 to 00:30 is inside its hours.
    const result = validateWith(oneStopPlan('p016', '23:30', '00:30'), solo('an', 0), real);
    expect(result).toEqual({ ok: true, violations: [] });
  });

  it('refuses a place whose opening hours are unknown', () => {
    const place = real.place('p001');
    if (place === undefined) throw new Error('p001 is in the dataset');
    const unknownHours = catalogOfPlaces([placeWithHours(place, null)]);
    const result = validateWith(oneStopPlan('p001', '10:00', '11:00'), solo('an', 0), unknownHours);
    expect(onlyViolation(result.violations)).toMatchObject({
      rule: 'V2',
      code: 'outside-opening-hours',
      placeId: 'p001',
    });
  });

  it('does not join days that have a closed gap between them', () => {
    const place = real.place('p001');
    if (place === undefined) throw new Error('p001 is in the dataset');
    const daytime = { open: '08:00', close: '17:00' };
    const hours: WeeklyHours = {
      mon: [daytime],
      tue: [daytime],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    };
    const daytimeCatalog = catalogOfPlaces([placeWithHours(place, hours)]);
    // Monday 16:00 to Tuesday 09:00 crosses the closed night 17:00 to 08:00.
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [{ placeId: 'p001', arrive: '16:00', leave: '09:00', items: [] }],
        },
      ],
    });
    const result = validateWith(plan, solo('an', 0), daytimeCatalog);
    expect(onlyViolation(result.violations).code).toBe('outside-opening-hours');
  });
});
