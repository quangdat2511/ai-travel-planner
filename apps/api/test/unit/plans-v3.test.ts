import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import { catalog, planOf, solo } from '../support/plan-fixtures.js';
import { onlyViolation, validateWith } from '../support/validator-fixtures.js';

let real: PlanCatalog;

beforeEach(async () => {
  real = await catalog();
});

describe('V3: the motorbike time fits each gap', () => {
  it('refuses a gap shorter than the travel time and names the later stop', () => {
    // p004 to p003 takes 6 minutes in the published matrix.
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [
            { placeId: 'p004', arrive: '09:00', leave: '10:00', items: [] },
            { placeId: 'p003', arrive: '10:03', leave: '11:00', items: [] },
          ],
        },
      ],
    });
    const result = validateWith(plan, solo('an', 0), real);
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V3',
      code: 'travel-time-too-short',
      dayIndex: 0,
      stopIndex: 1,
      placeId: 'p003',
    });
    expect(violation.message).toContain('6 minutes');
    expect(violation.message).toContain('3 minutes');
  });

  it('accepts a gap of exactly the travel time', () => {
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [
            { placeId: 'p004', arrive: '09:00', leave: '10:00', items: [] },
            { placeId: 'p003', arrive: '10:06', leave: '11:00', items: [] },
          ],
        },
      ],
    });
    expect(validateWith(plan, solo('an', 0), real).violations).toEqual([]);
  });
});
