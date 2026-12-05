import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import { catalog, item, oneStopPlan, solo } from '../support/plan-fixtures.js';
import { onlyViolation, validateWith } from '../support/validator-fixtures.js';

let real: PlanCatalog;

beforeEach(async () => {
  real = await catalog();
});

describe('V1: every place, item and member exists', () => {
  it('refuses an invented place and names the rule and the stop', () => {
    const result = validateWith(oneStopPlan('p999', '10:00', '11:00'), solo('an', 0), real);
    expect(result.ok).toBe(false);
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V1',
      code: 'unknown-place',
      path: 'days[0].stops[0].placeId',
      dayIndex: 0,
      stopIndex: 0,
      placeId: 'p999',
    });
    expect(violation.message).toContain('days[0].stops[0]');
    expect(violation.message).toContain('p999');
  });

  it('refuses an invented item on the menu of a real place', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('an', 'p001-m999')]),
      solo('an', 1_000_000),
      real,
    );
    expect(result.ok).toBe(false);
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V1',
      code: 'unknown-item',
      path: 'days[0].stops[0].items[0].itemId',
      placeId: 'p001',
      itemId: 'p001-m999',
    });
  });

  it('refuses an item that belongs to another place', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('an', 'p002-m1')]),
      solo('an', 0),
      real,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V1',
      code: 'item-wrong-place',
      itemId: 'p002-m1',
      placeId: 'p001',
    });
    expect(violation.message).toContain('p002');
  });

  it('refuses a member who is not in the plan', () => {
    const result = validateWith(
      oneStopPlan('p001', '10:00', '11:00', [item('chi', 'p001-m1')]),
      solo('an', 1_000_000),
      real,
    );
    const violation = onlyViolation(result.violations);
    expect(violation).toMatchObject({
      rule: 'V1',
      code: 'unknown-member',
      memberId: 'chi',
    });
  });
});
