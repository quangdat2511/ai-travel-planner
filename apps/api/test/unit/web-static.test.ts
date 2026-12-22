import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { scryptHasher } from '../../src/auth/passwords.js';
import { InMemorySessionStore } from '../../src/auth/sessions.js';
import { InMemoryGroupRepository } from '../../src/groups/repository.js';
import { InMemoryPlaceRepository } from '../../src/places/repository.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';

function createTempDist(): { parent: string; dir: string } {
  // Dot-prefixed parent ensures `sendFile` works inside `.claude/worktrees/...` and similar paths.
  const parent = mkdtempSync(path.join(tmpdir(), '.atp-web-'));
  const dir = path.join(parent, 'dist');
  mkdirSync(path.join(dir, 'assets'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>ATP</body></html>');
  writeFileSync(path.join(dir, 'assets', 'app-123.js'), 'console.log("ok");');
  return { parent, dir };
}

function makeAppWithWebDist(webDistDir?: string, commit?: string) {
  const accounts = new InMemoryAccountRepository();
  return createApp({
    places: new InMemoryPlaceRepository([]),
    groups: new InMemoryGroupRepository(),
    userPlaces: new InMemoryUserPlaceRepository(),
    sessions: new InMemorySessionStore((id) => accounts.passwordVersion(id)),
    accounts,
    passwords: scryptHasher({ N: 1024, r: 8, p: 1 }),
    cursorSecret: 'unit-test-cursor-secret-0123456789abcdef',
    ...(webDistDir === undefined ? {} : { webDistDir }),
    ...(commit === undefined ? {} : { commit }),
  });
}

describe('web static serving', () => {
  const tempParents: string[] = [];

  afterEach(() => {
    for (const parent of tempParents.splice(0)) {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('names the commit of the deploy in a meta tag of the page, and only a full hash', async () => {
    const { parent, dir } = createTempDist();
    tempParents.push(parent);
    writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>ATP</title></head><body>ATP</body></html>',
    );
    const commit = '8c03e25b7e0f4d6a9c1b2e3f4a5b6c7d8e9f0a1b';

    for (const route of ['/', '/plans']) {
      const res = await request(makeAppWithWebDist(dir, commit)).get(route);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      expect(res.text).toContain(`<meta name="atp-commit" content="${commit}" /></head>`);
    }
    for (const other of [undefined, 'abc123', '<script>', commit.toUpperCase()]) {
      const res = await request(makeAppWithWebDist(dir, other)).get('/');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('atp-commit');
      expect(res.text).toContain('<title>ATP</title></head>');
    }
  });

  it('serves index.html on / and SPA routes even under a dot-prefixed parent directory', async () => {
    const { parent, dir } = createTempDist();
    tempParents.push(parent);
    const app = makeAppWithWebDist(dir);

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
