import { cityInstant } from '../http/time.js';

export interface DailyPlanLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** City date (YYYY-MM-DD, Asia/Ho_Chi_Minh) of the current quota window. */
  date: string;
}

export interface DailyPlanLimiter {
  consume(userId: string, now: Date): Promise<DailyPlanLimitResult>;
}

/**
 * Limits how many new plans an account can start per city day (Asia/Ho_Chi_Minh, UTC+7),
 * protecting the shared model API key from public test-account abuse.
 */
export class InMemoryDailyPlanLimiter implements DailyPlanLimiter {
  private readonly usageByUser = new Map<string, { date: string; count: number }>();

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`Daily plan limit must be a positive integer, got ${limit}`);
    }
  }

  consume(userId: string, now: Date): Promise<DailyPlanLimitResult> {
    const today = cityInstant(now).slice(0, 10);
    const current = this.usageByUser.get(userId);
    const countToday = current?.date === today ? current.count : 0;

    if (countToday >= this.limit) {
      return Promise.resolve({
        allowed: false,
        limit: this.limit,
        remaining: 0,
        date: today,
      });
    }

    const nextCount = countToday + 1;
    this.usageByUser.set(userId, { date: today, count: nextCount });
    return Promise.resolve({
      allowed: true,
      limit: this.limit,
      remaining: this.limit - nextCount,
      date: today,
    });
  }
}
