import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadEvalConfig } from '../../src/config.js';
import { loadDataset } from '../../src/data/dataset.js';
import { parseEvalRequestsJsonl, type EvalRequest } from '../../src/eval/types.js';
import { computeEvalCost, validateEvalStops } from '../../src/eval/validator.js';
import {
  forecastForRequest,
  inForecastWindow,
  loadEvalWeather,
  parseEvalWeather,
} from '../../src/eval/weather.js';
import { catalogOf } from '../../src/plans/catalog.js';

const ROOT_DIR = fileURLToPath(new URL('../../../../', import.meta.url));
const EVAL_DATA_DIR = join(ROOT_DIR, 'travel-eval', 'data');

const PUBLISHED_EVAL_FILES: [relPath: string, sha256: string][] = [
  ['travel-eval/eval.mjs', 'ce6c207a54e54de4a8e6ffbb4e42831be59bbe3edaa0e8c85a29fb5031bff559'],
  [
    'travel-eval/dev-set/requests.jsonl',
    '893a0b6957b89aee2af5a57bf3e08b389ff878e909ff0e771925f9fe1dd9a1ea',
  ],
  [
    'travel-eval/dev-set/weather.json',
    'cc53fbc7231e155473d54e9ebecdb3c8b510e378043b3aa8d8774d365ea559b9',
  ],
  [
    'travel-eval/data/weather.json',
    'cc53fbc7231e155473d54e9ebecdb3c8b510e378043b3aa8d8774d365ea559b9',
  ],
];

describe('published travel-eval files', () => {
  it.each(PUBLISHED_EVAL_FILES)('keeps %s byte for byte as published', (relPath, sha256) => {
    const hash = createHash('sha256')
      .update(readFileSync(join(ROOT_DIR, relPath)))
      .digest('hex');
    expect(hash).toBe(sha256);
  });
});

describe('loadEvalConfig', () => {
  it('loads OpenRouter defaults without requiring CURSOR_SECRET', () => {
    const cfg = loadEvalConfig({});
    expect(cfg).toEqual({
      OPENROUTER_API_KEY: undefined,
      OPENROUTER_MODE: 'api',
      OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
      OPENROUTER_MODEL: 'deepseek/deepseek-v4.1-flash-1017',
    });
  });

  it('reads provided OpenRouter settings', () => {
    const cfg = loadEvalConfig({
      OPENROUTER_API_KEY: 'sk-eval',
      OPENROUTER_MODEL: 'gpt-4o-mini',
    });
    expect(cfg.OPENROUTER_API_KEY).toBe('sk-eval');
    expect(cfg.OPENROUTER_MODEL).toBe('gpt-4o-mini');
  });
});

describe('eval weather and requests', () => {
  it('loads frozen weather.json from data directory and enforces 7-day forecast window', async () => {
    const weather = await loadEvalWeather(EVAL_DATA_DIR);
    expect(weather.days.size).toBe(9);
    expect(inForecastWindow('2026-12-14', '2026-12-14')).toBe(true);
    expect(inForecastWindow('2026-12-14', '2026-12-20')).toBe(true);
    expect(inForecastWindow('2026-12-14', '2026-12-21')).toBe(false);
    expect(inForecastWindow('2026-12-14', '2026-12-24')).toBe(false);

    const forecast = forecastForRequest(weather, '2026-12-14');
    // 7 days (Dec 14..20) * 24 hours = 168 hours
    expect(forecast.rainPercentByHour.size).toBe(168);
  });

  it('parses all 12 dev-set requests', () => {
    const text = readFileSync(join(ROOT_DIR, 'travel-eval/dev-set/requests.jsonl'), 'utf8');
    const requests = parseEvalRequestsJsonl(text);
    expect(requests).toHaveLength(12);
    expect(requests[0]?.id).toBe('d01');
    expect(requests[11]?.id).toBe('d12');
  });
});

describe('eval cost and validator', () => {
  it('validates a legal stop and flags NO_ITEM, TRAVEL_TIME, CLOSED, OVER_CAP, and RAIN', async () => {
    const dataset = await loadDataset(EVAL_DATA_DIR);
    const catalog = catalogOf(dataset);
    const weather = await loadEvalWeather(EVAL_DATA_DIR);

    // p001 is War Remnants Museum (open 07:30-17:30 daily); pick its first menu item.
    const p001Menu = dataset.menuOf('p001');
    const p001Item = p001Menu[0];
    expect(p001Item).toBeDefined();
    if (p001Item === undefined) return;

    const req: EvalRequest = {
      id: 't-valid',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: ['history'] },
    };

    const okResult = validateEvalStops(
      [
        {
          date: '2026-12-14',
          place: 'p001',
          start: '09:00',
          end: '11:00',
          items: [{ item: p001Item.itemId }],
        },
      ],
      req,
      catalog,
      weather,
    );
    expect(okResult.valid).toBe(true);
    expect(okResult.perPersonCost).toEqual({ me: p001Item.priceVnd });

    // NO_ITEM when items is empty
    const noItem = validateEvalStops(
      [
        {
          date: '2026-12-14',
          place: 'p001',
          start: '09:00',
          end: '11:00',
          items: [],
        },
      ],
      req,
      catalog,
      weather,
    );
    expect(noItem.violations.some((v) => v.rule === 'NO_ITEM')).toBe(true);

    // TRAVEL_TIME when starting immediately at 08:00 from p014 to p001 (needs > 0 min)
    const tightTravel = validateEvalStops(
      [
        {
          date: '2026-12-14',
          place: 'p001',
          start: '08:00',
          end: '09:30',
          items: [{ item: p001Item.itemId }],
        },
      ],
      req,
      catalog,
      weather,
    );
    expect(tightTravel.violations.some((v) => v.rule === 'TRAVEL_TIME')).toBe(true);

    // CLOSED: p002 is closed on Mondays (2026-12-14 is Monday)
    const p002Item = dataset.menuOf('p002')[0];
    expect(p002Item).toBeDefined();
    if (p002Item === undefined) return;
    const closed = validateEvalStops(
      [
        {
          date: '2026-12-14',
          place: 'p002',
          start: '09:00',
          end: '10:30',
          items: [{ item: p002Item.itemId }],
        },
      ],
      req,
      catalog,
      weather,
    );
    expect(closed.violations.some((v) => v.rule === 'CLOSED')).toBe(true);

    // OVER_CAP: lowest cap binds every member in a group
    const groupReq: EvalRequest = {
      id: 't-group',
      asOf: '2026-12-14',
      dates: ['2026-12-14'],
      hours: { from: '08:00', to: '18:00' },
      startingPoint: 'p014',
      budget: {
        kind: 'group',
        total: 500000,
        members: [{ id: 'm1', cap: 50000 }, { id: 'm2', cap: 200000 }, { id: 'm3' }],
      },
      interests: { m1: ['history'], m2: ['history'], m3: ['history'] },
    };
    const overCap = validateEvalStops(
      [
        {
          date: '2026-12-14',
          place: 'p001',
          start: '09:00',
          end: '10:30',
          items: [{ item: p001Item.itemId }],
        },
      ],
      groupReq,
      catalog,
      weather,
    );
    // p001 ticket is 60,000 VND > lowest cap 50,000 VND -> all 3 members violate OVER_CAP
    expect(overCap.violations.filter((v) => v.rule === 'OVER_CAP')).toHaveLength(3);

    // RAIN: outdoor place on a rainy hour inside 7-day window fails; outside 7-day window passes
    const outdoor = dataset.places.find((p) => p.setting === 'outdoor' && p.openingHours !== null);
    expect(outdoor).toBeDefined();
    if (outdoor === undefined) return;
    const outdoorItem = dataset.menuOf(outdoor.id)[0];
    expect(outdoorItem).toBeDefined();
    if (outdoorItem === undefined) return;

    const rainyWeather = parseEvalWeather({
      days: {
        '2026-12-14': { holiday: null, rain: Array.from({ length: 24 }, () => 80) },
        '2026-12-24': { holiday: null, rain: Array.from({ length: 24 }, () => 90) },
      },
    });
    const rainyInside = validateEvalStops(
      [
        {
          date: '2026-12-14',
          place: outdoor.id,
          start: '10:00',
          end: '11:00',
          items: [{ item: outdoorItem.itemId }],
        },
      ],
      req,
      catalog,
      rainyWeather,
    );
    expect(rainyInside.violations.some((v) => v.rule === 'RAIN')).toBe(true);

    const rainyOutside = validateEvalStops(
      [
        {
          date: '2026-12-24',
          place: outdoor.id,
          start: '10:00',
          end: '11:00',
          items: [{ item: outdoorItem.itemId }],
        },
      ],
      { ...req, dates: ['2026-12-24'] },
      catalog,
      rainyWeather,
    );
    expect(rainyOutside.violations.some((v) => v.rule === 'RAIN')).toBe(false);

    // Cost computation with qty and `for`
    const cost = computeEvalCost(
      [
        {
          date: '2026-12-14',
          place: 'p001',
          start: '09:00',
          end: '10:30',
          items: [{ item: p001Item.itemId, qty: 2, for: ['me'] }],
        },
      ],
      req,
      catalog,
    );
    expect(cost.perPersonCost).toEqual({ me: p001Item.priceVnd * 2 });
  });
});
