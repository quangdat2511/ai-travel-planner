import { describe, expect, it } from 'vitest';
import {
  createForecastLoader,
  DEFAULT_FORECAST_TTL_MS,
  ForecastError,
  type WeatherFetchLike,
} from '../../src/plans/forecast.js';
import { hourNumberOf } from '../../src/plans/time.js';

function forecastResponse(
  probability: number,
  time = '2026-12-12T10:00',
): Awaited<ReturnType<WeatherFetchLike>> {
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        hourly: { time: [time], precipitation_probability: [probability] },
      }),
  };
}

describe('createForecastLoader', () => {
  it('caches a 7-day forecast within the TTL and refetches after expiry or window change', async () => {
    let calls = 0;
    let probability = 10;
    const loader = createForecastLoader(
      () => {
        calls += 1;
        return Promise.resolve(forecastResponse(probability));
      },
      { ttlMs: DEFAULT_FORECAST_TTL_MS },
    );

    const t0 = new Date('2026-12-12T08:00:00+07:00');
    const first = await loader(t0);
    expect(first.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(10);
    expect(calls).toBe(1);

    // Within TTL: served from cache without another network call.
    probability = 80;
    const second = await loader(new Date(t0.getTime() + DEFAULT_FORECAST_TTL_MS - 1_000));
    expect(second.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(10);
    expect(calls).toBe(1);

    // Past TTL: refetches fresh forecast.
    const third = await loader(new Date(t0.getTime() + DEFAULT_FORECAST_TTL_MS));
    expect(third.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(80);
    expect(calls).toBe(2);

    // Next city day (different 7-day window): refetches even within TTL.
    probability = 25;
    const nextDay = await loader(new Date('2026-12-13T00:05:00+07:00'));
    expect(nextDay.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(25);
    expect(calls).toBe(3);
  });

  it('deduplicates concurrent in-flight fetches for the same forecast window', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const loader = createForecastLoader(async () => {
      calls += 1;
      await gate;
      return forecastResponse(35);
    });

    const now = new Date('2026-12-12T08:00:00+07:00');
    const p1 = loader(now);
    const p2 = loader(now);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1).toBe(r2);
    expect(r1.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(35);
  });

  it('retries once on a transient error and succeeds on the retry', async () => {
    let calls = 0;
    const loader = createForecastLoader(
      () => {
        calls += 1;
        if (calls === 1) {
          return Promise.reject(new DOMException('timed out', 'TimeoutError'));
        }
        return Promise.resolve(forecastResponse(45));
      },
      { retries: 1 },
    );

    const forecast = await loader(new Date('2026-12-12T08:00:00+07:00'));
    expect(calls).toBe(2);
    expect(forecast.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(45);
  });

  it('falls back to a stale cached forecast for the same window when refresh fails', async () => {
    let calls = 0;
    let available = true;
    const loader = createForecastLoader(
      () => {
        calls += 1;
        if (!available) {
          return Promise.resolve({
            ok: false,
            status: 503,
            json: () => Promise.resolve({}),
          });
        }
        return Promise.resolve(forecastResponse(75));
      },
      { ttlMs: 60_000, retries: 1 },
    );

    const t0 = new Date('2026-12-12T08:00:00+07:00');
    const initial = await loader(t0);
    expect(initial.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(75);
    expect(calls).toBe(1);

    available = false;
    const stale = await loader(new Date(t0.getTime() + 120_000));
    expect(calls).toBe(3); // 1 initial + 1 refresh + 1 retry
    expect(stale.rainPercentByHour.get(hourNumberOf('2026-12-12', 10))).toBe(75);
  });

  it('throws when all attempts fail and there is no cached forecast for the window', async () => {
    let calls = 0;
    const loader = createForecastLoader(
      () => {
        calls += 1;
        return Promise.resolve({
          ok: false,
          status: 503,
          json: () => Promise.resolve({}),
        });
      },
      { retries: 1 },
    );

    await expect(loader(new Date('2026-12-12T08:00:00+07:00'))).rejects.toThrow(ForecastError);
    expect(calls).toBe(2);
  });
});
