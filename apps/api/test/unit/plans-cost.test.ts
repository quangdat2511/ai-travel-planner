import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanCatalog } from '../../src/plans/catalog.js';
import { computeCost, type CostResult } from '../../src/plans/cost.js';
import type { Plan } from '../../src/plans/schedule.js';
import { catalog, group, item, planOf, solo } from '../support/plan-fixtures.js';

let real: PlanCatalog;

beforeEach(async () => {
  real = await catalog();
});

function costOf(result: CostResult) {
  if (!result.ok) throw new Error('expected the cost of a valid plan');
  return result.cost;
}

function totalsOf(plan: Plan, spending: Parameters<typeof computeCost>[2]) {
  const cost = costOf(computeCost(plan, real, spending));
  return {
    perMember: Object.fromEntries(
      cost.perMember.map((member) => [member.memberId, member.totalVnd]),
    ),
    totalVnd: cost.totalVnd,
    stopTotals: cost.stops.map((stop) => stop.totalVnd),
  };
}

describe('computeCost', () => {
  it('sums the selected items for each member and for the group', () => {
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [
            {
              placeId: 'p001',
              arrive: '09:00',
              leave: '10:00',
              items: [
                item('an', 'p001-m1'), // 60,000
                item('binh', 'p001-m2'), // 30,000
                item('binh', 'p001-m2'), // 30,000
              ],
            },
          ],
        },
        {
          date: '2026-12-08',
          stops: [
            {
              placeId: 'p003',
              arrive: '09:00',
              leave: '10:00',
              items: [item('an', 'p003-m4')], // 100,000
            },
          ],
        },
      ],
    });

    expect(totalsOf(plan, group(1_000_000, { an: 500_000, binh: 500_000 }))).toEqual({
      perMember: { an: 160_000, binh: 60_000 },
      totalVnd: 220_000,
      stopTotals: [120_000, 100_000],
    });
  });

  it('does not add the ticket price of a place a second time', () => {
    // p001 has ticket_price_vnd 60000, and p001-m1 is that ticket in the menu. The visit costs
    // the selected item once, not the item plus the place's ticket price.
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [
            {
              placeId: 'p001',
              arrive: '09:00',
              leave: '10:00',
              items: [item('an', 'p001-m1')],
            },
          ],
        },
      ],
    });

    expect(totalsOf(plan, solo('an', 1_000_000))).toEqual({
      perMember: { an: 60_000 },
      totalVnd: 60_000,
      stopTotals: [60_000],
    });
  });

  it('counts a free item as zero and still lists the member who chose nothing', () => {
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [
            {
              placeId: 'p001',
              arrive: '09:00',
              leave: '10:00',
              items: [item('an', 'p001-m3')],
            },
          ],
        },
      ],
    });

    expect(totalsOf(plan, group(0, { an: 0, binh: null }))).toEqual({
      perMember: { an: 0, binh: 0 },
      totalVnd: 0,
      stopTotals: [0],
    });
  });

  it('reports every bad place, item, and member instead of throwing', () => {
    const plan = planOf({
      days: [
        {
          date: '2026-12-07',
          stops: [
            {
              placeId: 'p999',
              arrive: '09:00',
              leave: '10:00',
              items: [],
            },
            {
              placeId: 'p001',
              arrive: '10:00',
              leave: '11:00',
              items: [item('an', 'p999-m1'), item('an', 'p002-m1'), item('chi', 'p001-m1')],
            },
          ],
        },
      ],
    });

    const result = computeCost(plan, real, solo('an', 1_000_000));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'unknown-place',
        'unknown-item',
        'item-wrong-place',
        'unknown-member',
      ]),
    );
    expect(result.issues.every((issue) => issue.path.startsWith('days[0].stops['))).toBe(true);
  });
});
