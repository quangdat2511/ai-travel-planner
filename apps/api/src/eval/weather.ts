import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { buildForecast, ForecastError, type Forecast, type HourlyRain } from '../plans/forecast.js';
import { dayNumberOf } from '../plans/time.js';

export const FORECAST_WINDOW_DAYS = 7;

const weatherDaySchema = z.object({
  holiday: z.string().nullable().optional(),
  rain: z.array(z.number().min(0).max(100).nullable()).length(24),
});

const evalWeatherFileSchema = z.object({
  days: z.record(z.iso.date(), weatherDaySchema),
});

export interface EvalWeatherDay {
  readonly holiday: string | null;
  readonly rain: readonly (number | null)[];
}

export interface EvalWeatherData {
  readonly days: ReadonlyMap<string, EvalWeatherDay>;
}

/**
 * Loads frozen weather data from `<dataDir>/weather.json`.
 * Never calls any live weather API.
 */
export async function loadEvalWeather(dataDir: string): Promise<EvalWeatherData> {
  const filePath = join(dataDir, 'weather.json');
  let rawText: string;
  try {
    rawText = await readFile(filePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ForecastError(`could not read ${filePath}: ${message}`, { cause: error });
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ForecastError(`${filePath} is not valid JSON: ${message}`, { cause: error });
  }
  return parseEvalWeather(rawJson);
}

export function parseEvalWeather(value: unknown): EvalWeatherData {
  const parsed = evalWeatherFileSchema.safeParse(value);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'weather'}: ${issue.message}`)
      .join('; ');
    throw new ForecastError(`weather.json is invalid: ${detail}`);
  }
  const days = new Map<string, EvalWeatherDay>();
  for (const [date, entry] of Object.entries(parsed.data.days)) {
    days.set(date, {
      holiday: entry.holiday ?? null,
      rain: entry.rain,
    });
  }
  return { days };
}

/** `asOf` is day 1, so `asOf + 6` is the last day inside the 7-day forecast window. */
export function inForecastWindow(asOf: string, date: string): boolean {
  const offset = dayNumberOf(date) - dayNumberOf(asOf);
  return offset >= 0 && offset < FORECAST_WINDOW_DAYS;
}

/**
 * Builds a `Forecast` restricted to dates inside `[asOf, asOf + 6]`.
 * Dates outside the 7-day forecast window are omitted so the rain rule does not apply to them.
 */
export function forecastForRequest(weather: EvalWeatherData, asOf: string): Forecast {
  const hours: HourlyRain[] = [];
  for (const [date, day] of weather.days) {
    if (!inForecastWindow(asOf, date)) continue;
    day.rain.forEach((prob, hour) => {
      hours.push({
        date,
        hour,
        probabilityPercent: prob,
      });
    });
  }
  return buildForecast(hours);
}
