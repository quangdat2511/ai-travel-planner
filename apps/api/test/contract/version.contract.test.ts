// docs/contract/version.md: the commit of the deploy.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../support/app.js';

const COMMIT = '8c03e25b7e0f4d6a9c1b2e3f4a5b6c7d8e9f0a1b';

describe('GET /v1/version', () => {
  it('answers the commit of the deploy without a session', async () => {
    const { app } = makeTestApp({ commit: COMMIT });
    const res = await request(app).get('/v1/version');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ commit: COMMIT, shortCommit: '8c03e25' });
  });

  it('answers null for both fields when the host gives no commit', async () => {
    const { app } = makeTestApp();
    const res = await request(app).get('/v1/version');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ commit: null, shortCommit: null });
  });

  it('answers 404 not-found for another method', async () => {
    const { app } = makeTestApp({ commit: COMMIT });
    const res = await request(app).post('/v1/version');

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
  });
});
