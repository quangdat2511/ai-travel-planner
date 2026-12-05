import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import { catalog, oneStopPlan, planOf, solo } from '../support/plan-fixtures.js';
import { onlyViolation, validateWith } from '../support/validator-fixtures.js';
import { weatherFixture } from '../support/weather-fixtures.js';

let real: PlanCatalog;

beforeEach(async () => {
  real = await catalog();
});

const forecast = weatherFixture('weather-rain.json');

describe('V5: no outdoor stop above 60% chance of rain', () => {
  it('refuses an outdoor stop in an hour above 60%', () => {
    const result = validateWith(
      oneStopPlan('p016', '09:00', '10:00'),
      solo('an', 0),
      real,
      forecast,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V5',
      code: 'rain-risk',
      dayIndex: 0,
      stopIndex: 0,
      placeId: 'p016',
    });
    expect(violation.message).toContain('61%');
    expect(violation.message).toContain('2026-12-07');
  });

  it('accepts an outdoor stop at exactly 60%', () => {
    const result = validateWith(
      oneStopPlan('p016', '08:00', '09:00'),
      solo('an', 0),
      real,
      forecast,
    );
    expect(result.violations).toEqual([]);
  });

  it('refuses an outdoor stop that touches only one rainy hour of a longer visit', () => {
    const result = validateWith(
      oneStopPlan('p016', '10:30', '11:30'),
      solo('an', 0),
      real,
      forecast,
    );
    const violation = onlyViolation(result.violations);
    expect(violation.code).toBe('rain-risk');
    expect(violation.message).toContain('100%');
    expect(violation.message).toContain('10:00');
  });

  it('ignores the rain for an indoor stop', () => {
    // p001 is indoors, and the forecast has 61% at 09:00 on this date.
    const result = validateWith(
      oneStopPlan('p001', '09:00', '10:00'),
      solo('an', 0),
      real,
      forecast,
    );
    expect(result.violations).toEqual([]);
  });

  it('reads the forecast of the hour after midnight', () => {
    const result = validateWith(
      oneStopPlan('p016', '23:30', '00:30'),
      solo('an', 0),
      real,
      forecast,
    );
    const violation = onlyViolation(result.violations);
    expect(violation.code).toBe('rain-risk');
    expect(violation.message).toContain('80%');
    expect(violation.message).toContain('23:00');
  });

  it('does not invent a value for an hour outside the forecast', () => {
    // The fixture stops at 2026-12-13; 2026-12-14 is outside it.
    const plan = planOf({
      days: [
        {
          date: '2026-12-14',
          stops: [{ placeId: 'p016', arrive: '12:00', leave: '13:00', items: [] }],
        },
      ],
    });
    expect(validateWith(plan, solo('an', 0), real, forecast).violations).toEqual([]);
  });
});
