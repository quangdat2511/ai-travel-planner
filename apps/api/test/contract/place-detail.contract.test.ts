import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../support/app.js';
import { expectProblem } from '../support/contract.js';
import { TOKENS } from '../support/fixtures.js';

describe('GET /v1/places/{placeId}', () => {
  it('returns the place and its menu for an anonymous caller', async () => {
    const { app } = makeTestApp({
      menuOf: (placeId) =>
        placeId === 'bao-tang-mau'
          ? [
              {
                itemId: 'item-1',
                placeId: 'bao-tang-mau',
                name: 'Vé vào cổng',
                kind: 'ticket',
                priceVnd: 40_000,
              },
            ]
          : [],
    });

    const res = await request(app).get('/v1/places/bao-tang-mau');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers.vary).toBe('Authorization, Cookie');
    expect(res.body).toMatchObject({
      id: 'bao-tang-mau',
      status: 'checked',
      menu: [{ itemId: 'item-1', name: 'Vé vào cổng', kind: 'ticket', priceVnd: 40_000 }],
    });
    expect(res.body).not.toHaveProperty('me');
  });

  it('includes `me` and private no-store cache headers for a signed-in caller', async () => {
    const { app } = makeTestApp();

    const res = await request(app)
      .get('/v1/places/bao-tang-mau')
      .set('Authorization', `Bearer ${TOKENS.an}`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers.vary).toBe('Authorization, Cookie');
    expect(res.body).toHaveProperty('me');
  });

  it('returns 401 unauthenticated when the Authorization header is invalid', async () => {
    const { app } = makeTestApp();

    const res = await request(app)
      .get('/v1/places/cho-ben-thanh')
      .set('Authorization', 'Bearer bad-token');

    expectProblem(res, 'unauthenticated');
  });

  it('returns 404 not-found when no place has the id', async () => {
    const { app } = makeTestApp();

    const res = await request(app).get('/v1/places/does-not-exist');

    expectProblem(res, 'not-found');
  });

  it('returns 403 forbidden for an incomplete place when caller is not admin, and 200 for admin', async () => {
    const { app } = makeTestApp();

    const anonRes = await request(app).get('/v1/places/quan-moi-mo');
    expectProblem(anonRes, 'forbidden');

    const userRes = await request(app)
      .get('/v1/places/quan-moi-mo')
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expectProblem(userRes, 'forbidden');

    const adminRes = await request(app)
      .get('/v1/places/quan-moi-mo')
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toMatchObject({ id: 'quan-moi-mo', status: 'incomplete' });
  });

  it('returns 405 method-not-allowed for POST /v1/places/{placeId}', async () => {
    const { app } = makeTestApp();

    const res = await request(app).post('/v1/places/cho-ben-thanh');

    expectProblem(res, 'method-not-allowed');
    expect(res.headers.allow).toBe('GET, HEAD');
  });
});
