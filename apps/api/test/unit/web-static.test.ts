import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { InMemorySessionStore } from '../../src/auth/sessions.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';

function createTempDist(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'atp-web-dist-'));
  mkdirSync(path.join(dir, 'assets'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>ATP</body></html>');
  writeFileSync(path.join(dir, 'assets', 'app-123.js'), 'console.log("ok");');
  return dir;
}

function makeAppWithWebDist(webDistDir?: string) {
  return createApp({
    places: new InMemoryPlaceRepository([]),
    groups: new InMemoryGroupRepository(),
    userPlaces: new InMemoryUserPlaceRepository(),
    sessions: new InMemorySessionStore(),
    cursorSecret: 'unit-test-cursor-secret-0123456789abcdef',
    ...(webDistDir === undefined ? {} : { webDistDir }),
  });
}

describe('web static serving', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves index.html on / and SPA routes while keeping /v1 404s as problem details', async () => {
    const dist = createTempDist();
    tempDirs.push(dist);
    const app = makeAppWithWebDist(dist);

    const rootRes = await request(app).get('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers['content-type']).toMatch(/^text\/html/);
    expect(rootRes.headers['cache-control']).toBe('no-cache');
    expect(rootRes.text).toContain('ATP');

    const spaRes = await request(app).get('/planner/weekend');
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers['content-type']).toMatch(/^text\/html/);

    const assetRes = await request(app).get('/assets/app-123.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers['cache-control']).toContain('immutable');

    const missingAssetRes = await request(app).get('/assets/missing.js');
    expect(missingAssetRes.status).toBe(404);

    const apiMissingRes = await request(app).get('/v1/does-not-exist');
    expect(apiMissingRes.status).toBe(404);
    expect(apiMissingRes.headers['content-type']).toMatch(/^application\/problem\+json/);
  });

  it('does not crash when webDistDir does not exist', async () => {
    const app = makeAppWithWebDist(path.join(tmpdir(), 'non-existent-atp-dist-xyz'));
    const res = await request(app).get('/v1/places');
    expect(res.status).toBe(200);
  });
});
