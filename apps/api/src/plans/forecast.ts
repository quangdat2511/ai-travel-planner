import { z } from 'zod';
import { hourNumberOf } from './time.js';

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
