import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import { catalog, group, item, oneStopPlan, solo } from '../support/plan-fixtures.js';
import { onlyViolation, validateWith } from '../support/validator-fixtures.js';

let real: PlanCatalog;

beforeEach(async () => {
  real = await catalog();
});

describe('V4: spending stays inside the limits', () => {
  it('refuses a solo traveler who spends more than their budget', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('an', 'p001-m1')]),
      solo('an', 59_999),
      real,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V4',
      code: 'over-budget',
      dayIndex: 0,
      stopIndex: 0,
      memberId: 'an',
    });
    expect(violation.message).toContain('60000');
    expect(violation.message).toContain('59999');
  });

  it('accepts spending exactly at the solo budget', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('an', 'p001-m1')]),
      solo('an', 60_000),
      real,
    );
    expect(result.violations).toEqual([]);
  });

  it('refuses a member over the lowest cap of the group', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [
        item('an', 'p001-m1'), // 60,000
        item('an', 'p001-m2'), // 30,000
        item('binh', 'p001-m3'), // 0
      ]),
      group(500_000, { an: 100_000, binh: 50_000 }),
      real,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V4',
      code: 'over-member-cap',
      memberId: 'an',
      dayIndex: 0,
      stopIndex: 0,
    });
    expect(violation.message).toContain('90000');
    expect(violation.message).toContain('50000');
  });

  it('refuses a member with no cap of their own over the lowest cap of the group', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('binh', 'p001-m1')]), // 60,000
      group(500_000, { an: 50_000, binh: null }),
      real,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V4',
      code: 'over-member-cap',
      memberId: 'binh',
    });
    expect(violation.message).toContain('50000');
  });

  it('applies only the member caps when the group has no total yet', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('an', 'p001-m1')]), // 60,000
      group(null, { an: 100_000, binh: null }),
      real,
    );
    expect(result.violations).toEqual([]);
  });

  it('refuses a group over its total even when every member is under the lowest cap', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [
        item('an', 'p001-m1'), // 60,000
        item('binh', 'p001-m2'), // 30,000
      ]),
      group(70_000, { an: 100_000, binh: 100_000 }),
      real,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V4',
      code: 'over-group-total',
      dayIndex: 0,
      stopIndex: 0,
    });
    expect(violation.message).toContain('90000');
    expect(violation.message).toContain('70000');
  });
});
