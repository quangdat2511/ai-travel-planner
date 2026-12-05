import { describe, expect, it } from 'vitest';
import { parsePlan, planSchema } from '../../src/plans/schedule.js';

const valid = {
  days: [
    {
      date: '2026-12-07',
      stops: [
        {
          placeId: 'p001',
          arrive: '09:00',
          leave: '10:30',
          items: [{ memberId: 'an', itemId: 'p001-m1' }],
        },
      ],
    },
  ],
};

function issuesOf(value: unknown): string[] {
  const result = parsePlan(value);
  if (result.ok) return [];
  return result.issues.map((issue) => `${issue.path}: ${issue.message}`);
}

describe('planSchema', () => {
  it('accepts a plan of days, stops and selected items', () => {
    const result = planSchema.safeParse(valid);
    expect(result.success).toBe(true);
  });

  it('refuses a field that the schema does not know', () => {
    const value = {
      ...valid,
      days: [
        {
          ...valid.days[0],
          stops: [{ ...valid.days[0]?.stops[0], costVnd: 0 }],
        },
      ],
    };
    expect(issuesOf(value)).toEqual(
      expect.arrayContaining([expect.stringMatching(/Unrecognized key/)]),
    );
  });

  it('refuses a stop of zero minutes', () => {
    const value = {
      days: [
        {
          date: '2026-12-07',
          stops: [{ placeId: 'p001', arrive: '09:00', leave: '09:00', items: [] }],
        },
      ],
    };
    expect(issuesOf(value)).toEqual(
      expect.arrayContaining([
        'days.0.stops.0.leave: must differ from arrive, because a stop of zero minutes is not a visit',
      ]),
    );
  });

  it('refuses a date that does not exist', () => {
    const value = { days: [{ date: '2026-02-29', stops: [] }] };
    expect(issuesOf(value).length).toBeGreaterThan(0);
  });

  it('refuses the same date twice', () => {
    const day = { date: '2026-12-07', stops: [] };
    const value = { days: [day, day] };
    expect(issuesOf(value)).toEqual(
      expect.arrayContaining([
        'days.1.date: repeats 2026-12-07; a schedule has one entry for each date',
      ]),
    );
  });

  it('refuses a plan with no stop at all', () => {
    expect(issuesOf({ days: [{ date: '2026-12-07', stops: [] }] })).toEqual(
      expect.arrayContaining(['days: must hold at least one stop']),
    );
  });

  it('refuses a clock time outside a day', () => {
    const value = {
      days: [
        {
          date: '2026-12-07',
          stops: [{ placeId: 'p001', arrive: '24:00', leave: '25:00', items: [] }],
        },
      ],
    };
    expect(issuesOf(value).length).toBeGreaterThan(0);
  });
});
