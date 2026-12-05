import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseForecastFile, type Forecast } from '../../src/plans/forecast.js';

export const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** The fixed weather file of the V5 tests. */
export function weatherFixture(name: string): Forecast {
  const value: unknown = JSON.parse(readFileSync(join(FIXTURES_DIR, name), 'utf8'));
  return parseForecastFile(value);
}
