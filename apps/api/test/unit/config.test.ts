import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { envSchema, loadConfig, loadMigrateConfig } from '../../src/config.js';

const exampleFile = readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8');
const exampleLines = exampleFile
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

describe('.env.example', () => {
  it('lists every variable that src/config.ts reads, and nothing else', () => {
    const listed = exampleLines.map((line) => line.split('=')[0]).sort();
    expect(listed).toEqual(Object.keys(envSchema.shape).sort());
  });

  it('has no value for any variable', () => {
    for (const line of exampleLines) {
      expect(line, `${line} must not carry a value`).toMatch(/^[A-Z0-9_]+=$/);
    }
  });
});

describe('loadConfig', () => {
  const secret = 'x'.repeat(32);

  it('applies defaults for empty values', () => {
    const config = loadConfig({ CURSOR_SECRET: secret, PORT: '', DATA_DIR: '' });
    expect(config).toEqual({
      CURSOR_SECRET: secret,
      PORT: 3000,
      DATA_DIR: '../../data',
      OPENROUTER_MODE: 'api',
      OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
      OPENROUTER_MODEL: 'deepseek/deepseek-v4.1-flash-1017',
      PLAN_DAILY_LIMIT: 20,
    });
  });

  it('accepts OpenRouter settings and daily plan limit', () => {
    const config = loadConfig({
      CURSOR_SECRET: secret,
      OPENROUTER_API_KEY: 'sk-test-key',
      OPENROUTER_MODE: 'headless',
      OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
      OPENROUTER_MODEL: 'gpt-4o-mini',
      PLAN_DAILY_LIMIT: '5',
    });
    expect(config.OPENROUTER_API_KEY).toBe('sk-test-key');
    expect(config.OPENROUTER_MODE).toBe('headless');
    expect(config.OPENROUTER_MODEL).toBe('gpt-4o-mini');
    expect(config.PLAN_DAILY_LIMIT).toBe(5);
  });

  it('refuses invalid OPENROUTER_BASE_URL without printing it', () => {
    const env = { CURSOR_SECRET: secret, OPENROUTER_BASE_URL: 'not-a-secret-url' };
    expect(() => loadConfig(env)).toThrow(/OPENROUTER_BASE_URL/);
    expect(() => loadConfig(env)).not.toThrow(/not-a-secret-url/);
  });

  it('refuses a short cursor secret and does not print it', () => {
    expect(() => loadConfig({ CURSOR_SECRET: 'short-secret' })).toThrow(/CURSOR_SECRET/);
    expect(() => loadConfig({ CURSOR_SECRET: 'short-secret' })).not.toThrow(/short-secret/);
  });

  it('accepts a Postgres URL in DATABASE_URL, and leaves it out when empty', () => {
    const url = 'postgresql://localhost:5432/atp';
    expect(loadConfig({ CURSOR_SECRET: secret, DATABASE_URL: url }).DATABASE_URL).toBe(url);
    expect(loadConfig({ CURSOR_SECRET: secret, DATABASE_URL: '' }).DATABASE_URL).toBeUndefined();
  });

  it('refuses another kind of URL in DATABASE_URL and does not print it', () => {
    const env = { CURSOR_SECRET: secret, DATABASE_URL: 'mysql://do-not-print.example/atp' };
    expect(() => loadConfig(env)).toThrow(/DATABASE_URL/);
    expect(() => loadConfig(env)).not.toThrow(/do-not-print/);
  });
});

describe('loadMigrateConfig', () => {
  it('needs DATABASE_URL and nothing else', () => {
    const url = 'postgres://localhost/atp';
    expect(loadMigrateConfig({ DATABASE_URL: url })).toEqual({ DATABASE_URL: url });
    expect(() => loadMigrateConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadMigrateConfig({ DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });
});
