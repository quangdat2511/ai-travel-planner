import { describe, expect, it } from 'vitest';
import { InMemoryDailyPlanLimiter } from '../../src/plans/rate-limit.js';

describe('InMemoryDailyPlanLimiter', () => {
  it('allows up to the daily limit per user and blocks further plans', async () => {
    const limiter = new InMemoryDailyPlanLimiter(2);
    const now = new Date('2026-12-12T10:00:00+07:00');

    const r1 = await limiter.consume('u-an', now);
    expect(r1).toEqual({ allowed: true, limit: 2, remaining: 1, date: '2026-12-12' });

    const r2 = await limiter.consume('u-an', now);
    expect(r2).toEqual({ allowed: true, limit: 2, remaining: 0, date: '2026-12-12' });

    const r3 = await limiter.consume('u-an', now);
    expect(r3).toEqual({ allowed: false, limit: 2, remaining: 0, date: '2026-12-12' });

    // Another user has their own quota.
    const other = await limiter.consume('u-binh', now);
    expect(other).toEqual({ allowed: true, limit: 2, remaining: 1, date: '2026-12-12' });
  });

  it('resets at midnight in Asia/Ho_Chi_Minh (UTC+7)', async () => {
    const limiter = new InMemoryDailyPlanLimiter(1);
    const beforeMidnightCity = new Date('2026-12-12T23:59:59+07:00');
    const afterMidnightCity = new Date('2026-12-13T00:00:00+07:00');

    expect((await limiter.consume('u-an', beforeMidnightCity)).allowed).toBe(true);
    expect((await limiter.consume('u-an', beforeMidnightCity)).allowed).toBe(false);

    const nextDay = await limiter.consume('u-an', afterMidnightCity);
    expect(nextDay).toEqual({ allowed: true, limit: 1, remaining: 0, date: '2026-12-13' });
  });
});
