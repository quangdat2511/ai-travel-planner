import { z } from 'zod';
import { cityInstant } from '../http/time.js';
import { dateOfDayNumber, dayNumberOf, hourNumberOf } from './time.js';

// The chance of rain for one hour of city time. The class publishes `travel-eval/README.md` on
// 7 Dec 2026, and the CLI of #17 maps its weather file to `HourlyRain[]`. The validator takes the
// `Forecast` interface below, so a test can use a fixed file and the deployment can use Open-Meteo.

export const RAIN_LIMIT_PERCENT = 60;

export interface HourlyRain {
  /** A city date, `YYYY-MM-DD`. */
  date: string;
  /** 0 to 23, city time. */
  hour: number;
  /** The chance of rain in percent. `null` means that the source had no value for that hour. */
  probabilityPercent: number | null;
}

export interface Forecast {
  /**
   * The chance of rain for an absolute hour index (see `hourNumberOf`). A missing key means that
   * the hour is outside the forecast, so the validator cannot say anything about it. `null` means
   * that the forecast covers the hour but has no value.
   */
  readonly rainPercentByHour: ReadonlyMap<number, number | null>;
}

export const hourlyRainSchema = z
  .object({
    date: z.iso.date(),
    hour: z.int().min(0).max(23),
    probabilityPercent: z.number().min(0).max(100).nullable(),
  })
  .strict();

export const forecastFileSchema = z
  .object({
    hours: z.array(hourlyRainSchema),
  })
  .strict();

export class ForecastError extends Error {
  override readonly name = 'ForecastError';
}

/** Builds a forecast, and refuses two values for the same hour. */
export function buildForecast(hours: readonly HourlyRain[]): Forecast {
  const rainPercentByHour = new Map<number, number | null>();
  for (const entry of hours) {
    const key = hourNumberOf(entry.date, entry.hour);
    if (rainPercentByHour.has(key)) {
      throw new ForecastError(
        `the forecast gives more than one value for ${entry.date}T${String(entry.hour).padStart(2, '0')}:00`,
      );
    }
    rainPercentByHour.set(key, entry.probabilityPercent);
  }
  return { rainPercentByHour };
}

/** Parses a fixed weather file of the shape in `test/fixtures/`. Throws a `ForecastError`. */
export function parseForecastFile(value: unknown): Forecast {
  const result = forecastFileSchema.safeParse(value);
  if (!result.success) {
    const detail = result.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'forecast'}: ${issue.message}`)
      .join('; ');
    throw new ForecastError(`the weather file is invalid: ${detail}`);
  }
  return buildForecast(result.data.hours);
}

export interface Holiday {
  date: string;
  name: string;
  nameEn: string;
}

const FIXED_HOLIDAYS: readonly { monthDay: string; name: string; nameEn: string }[] = [
  { monthDay: '01-01', name: 'Tết Dương lịch', nameEn: "New Year's Day" },
  { monthDay: '04-30', name: 'Ngày Giải phóng miền Nam', nameEn: 'Reunification Day' },
  { monthDay: '05-01', name: 'Quốc tế Lao động', nameEn: 'International Workers Day' },
  { monthDay: '09-02', name: 'Quốc khánh', nameEn: 'National Day' },
];

const LUNAR_HOLIDAYS: readonly Holiday[] = [
  { date: '2026-02-16', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2026-02-17', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2026-02-18', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2026-02-19', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2026-02-20', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2026-04-26', name: 'Giỗ Tổ Hùng Vương', nameEn: 'Hung Kings Commemoration Day' },
  { date: '2027-02-05', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2027-02-06', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2027-02-07', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2027-02-08', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2027-02-09', name: 'Tết Nguyên Đán', nameEn: 'Lunar New Year' },
  { date: '2027-04-16', name: 'Giỗ Tổ Hùng Vương', nameEn: 'Hung Kings Commemoration Day' },
];

/** Returns Vietnam public holidays falling within `[startDate, endDate]` (inclusive). */
export function vietnamHolidaysInRange(startDate: string, endDate: string): readonly Holiday[] {
  const startDay = dayNumberOf(startDate);
  const endDay = dayNumberOf(endDate);
  if (endDay < startDay) return [];

  const lunarByDate = new Map(LUNAR_HOLIDAYS.map((h) => [h.date, h]));
  const holidays: Holiday[] = [];
  for (let day = startDay; day <= endDay; day++) {
    const date = dateOfDayNumber(day);
    const fixed = FIXED_HOLIDAYS.find((h) => h.monthDay === date.slice(5));
    if (fixed !== undefined) {
      holidays.push({ date, name: fixed.name, nameEn: fixed.nameEn });
      continue;
    }
    const lunar = lunarByDate.get(date);
    if (lunar !== undefined) holidays.push(lunar);
  }
  return holidays;
}

const openMeteoResponseSchema = z.object({
  hourly: z.object({
    time: z.array(z.string()),
    precipitation_probability: z.array(z.number().min(0).max(100).nullable()),
  }),
});

export type WeatherFetchLike = (
  url: string,
  init: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const HCMC_LAT = 10.7769;
const HCMC_LON = 106.7009;

export function forecastWindow(now: Date): { firstDay: string; lastDay: string } {
  const firstDay = cityInstant(now).slice(0, 10);
  return { firstDay, lastDay: dateOfDayNumber(dayNumberOf(firstDay) + 6) };
}

export interface ForecastLoaderOptions {
  /** How long a cached 7-day forecast stays fresh before refetching (default: 15 minutes). */
  ttlMs?: number;
  /** Per-attempt HTTP timeout in milliseconds (default: 3_000). */
  timeoutMs?: number;
  /** Number of retry attempts after the initial attempt fails (default: 1). */
  retries?: number;
}

export const DEFAULT_FORECAST_TTL_MS = 15 * 60 * 1_000;
export const DEFAULT_FORECAST_TIMEOUT_MS = 3_000;
export const DEFAULT_FORECAST_RETRIES = 1;

export function createForecastLoader(
  fetchFn: WeatherFetchLike = fetch,
  options: ForecastLoaderOptions = {},
) {
  const ttlMs = options.ttlMs ?? DEFAULT_FORECAST_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FORECAST_TIMEOUT_MS;
  const retries = Math.max(0, options.retries ?? DEFAULT_FORECAST_RETRIES);

  let cached: { key: string; forecast: Forecast; fetchedAtMs: number } | null = null;
  let inFlight: { key: string; promise: Promise<Forecast> } | null = null;

  return async (now: Date): Promise<Forecast> => {
    const { firstDay, lastDay } = forecastWindow(now);
    const key = `${firstDay}:${lastDay}`;
    const nowMs = now.getTime();

    if (cached !== null && cached.key === key && nowMs - cached.fetchedAtMs < ttlMs) {
      return cached.forecast;
    }

    if (inFlight !== null && inFlight.key === key) {
      return inFlight.promise;
    }

    const fetchWithRetry = async (): Promise<Forecast> => {
      let lastError: unknown;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const forecast = await fetchOpenMeteoForecast(
            firstDay,
            lastDay,
            fetchFn,
            AbortSignal.timeout(timeoutMs),
          );
          cached = { key, forecast, fetchedAtMs: nowMs };
          return forecast;
        } catch (error) {
          lastError = error;
        }
      }
      if (cached !== null && cached.key === key) {
        return cached.forecast;
      }
      throw lastError;
    };

    const promise = fetchWithRetry().finally(() => {
      if (inFlight?.promise === promise) {
        inFlight = null;
      }
    });
    inFlight = { key, promise };
    return promise;
  };
}

/** Fetches hourly precipitation probability for Ho Chi Minh City from Open-Meteo. */
export async function fetchOpenMeteoForecast(
  startDate: string,
  endDate: string,
  fetchFn: WeatherFetchLike = fetch,
  signal?: AbortSignal,
): Promise<Forecast> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${HCMC_LAT}&longitude=${HCMC_LON}` +
    `&hourly=precipitation_probability&timezone=Asia%2FHo_Chi_Minh` +
    `&start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}`;
  const response = await fetchFn(url, signal !== undefined ? { signal } : {});
  if (!response.ok) {
    throw new ForecastError(`Open-Meteo returned HTTP ${response.status}`);
  }
  const parsed = openMeteoResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new ForecastError('Open-Meteo returned an unexpected payload shape');
  }
  const { time, precipitation_probability: probs } = parsed.data.hourly;
  if (time.length !== probs.length) {
    throw new ForecastError('Open-Meteo hourly arrays have mismatched lengths');
  }
  const hours: HourlyRain[] = [];
  for (let i = 0; i < time.length; i++) {
    const stamp = time[i];
    if (stamp === undefined) continue;
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):\d{2}/.exec(stamp);
    if (match === null) continue;
    const date = match[1];
    const hour = Number(match[2]);
    if (date === undefined) continue;
    hours.push({
      date,
      hour,
      probabilityPercent: probs[i] ?? null,
    });
  }
  return buildForecast(hours);
}
