// docs/contract/user-places.md: want-to-go list, check-ins, and 1-5 star reviews gated on check-in.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeTestApp } from '../support/app.js';
import { errorFields } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { TOKENS } from '../support/fixtures.js';

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?\+07:00$/;

const reviewShape = z
  .object({
    id: z.string().min(1),
    placeId: z.string().min(1),
    authorId: z.string().min(1),
    authorDisplayName: z.string().min(1),
    rating: z.int().min(1).max(5),
    comment: z.string().nullable(),
    createdAt: z.string().regex(INSTANT),
    updatedAt: z.string().regex(INSTANT),
  })
  .strict();

const CHECKED_PLACE_ID = 'ca-phe-den';
const SECOND_CHECKED_PLACE_ID = 'cong-vien-xanh';
const INCOMPLETE_PLACE_ID = 'quan-chua-co-menu';

describe('user places and reviews contract', () => {
  it('requires authentication on /v1/me/* place endpoints', async () => {
    const { app } = makeTestApp();

    expectProblem(await request(app).get('/v1/me/places'), 'unauthenticated');
    expectProblem(
      await request(app).put(`/v1/me/want-to-go/${CHECKED_PLACE_ID}`),
      'unauthenticated',
    );
    expectProblem(
      await request(app).delete(`/v1/me/want-to-go/${CHECKED_PLACE_ID}`),
      'unauthenticated',
    );
    expectProblem(
      await request(app).put(`/v1/me/check-ins/${CHECKED_PLACE_ID}`),
      'unauthenticated',
    );
  });

  it('adds and removes want-to-go places, checks in idempotently, and lists them newest first', async () => {
    const { app, clock } = makeTestApp();
    clock.set('2026-12-22T07:00:00Z');

    const add1 = await request(app)
      .put(`/v1/me/want-to-go/${CHECKED_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(add1.status).toBe(200);
    expect(add1.headers['cache-control']).toBe('no-store');
    expect(add1.body).toEqual({
      placeId: CHECKED_PLACE_ID,
      wantToGo: true,
      visited: false,
      addedAt: '2026-12-22T14:00:00+07:00',
    });

    clock.set('2026-12-22T08:00:00Z');
    // Idempotent repeat keeps original addedAt.
    const add1Again = await request(app)
      .put(`/v1/me/want-to-go/${CHECKED_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(add1Again.status).toBe(200);
    expect((add1Again.body as { addedAt: string }).addedAt).toBe('2026-12-22T14:00:00+07:00');

    const add2 = await request(app)
      .put(`/v1/me/want-to-go/${SECOND_CHECKED_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(add2.status).toBe(200);

    clock.set('2026-12-22T09:00:00Z');
    const checkInRes = await request(app)
      .put(`/v1/me/check-ins/${CHECKED_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(checkInRes.status).toBe(200);
    expect(checkInRes.body).toEqual({
      placeId: CHECKED_PLACE_ID,
      wantToGo: true,
      visited: true,
      visitedAt: '2026-12-22T16:00:00+07:00',
    });

    const listRes = await request(app)
      .get('/v1/me/places')
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(listRes.status).toBe(200);
    const listBody = listRes.body as {
      wantToGo: { place: { id: string } }[];
      visited: { place: { id: string; me: { wantToGo: boolean; visited: boolean } } }[];
    };
    expect(listBody.wantToGo.map((item) => item.place.id)).toEqual([
      SECOND_CHECKED_PLACE_ID,
      CHECKED_PLACE_ID,
    ]);
    expect(listBody.visited.map((item) => item.place.id)).toEqual([CHECKED_PLACE_ID]);
    expect(listBody.visited[0]?.place.me).toEqual({ wantToGo: true, visited: true });

    const delRes = await request(app)
      .delete(`/v1/me/want-to-go/${CHECKED_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body).toEqual({
      placeId: CHECKED_PLACE_ID,
      wantToGo: false,
      visited: true,
    });
  });

  it('enforces place visibility (404 unknown, 403 incomplete for non-admin)', async () => {
    const { app } = makeTestApp();

    expectProblem(
      await request(app)
        .put('/v1/me/want-to-go/no-such-place')
        .set('Authorization', `Bearer ${TOKENS.an}`),
      'not-found',
    );
    expectProblem(
      await request(app)
        .put(`/v1/me/check-ins/${INCOMPLETE_PLACE_ID}`)
        .set('Authorization', `Bearer ${TOKENS.an}`),
      'forbidden',
    );
    const adminCheckIn = await request(app)
      .put(`/v1/me/check-ins/${INCOMPLETE_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expect(adminCheckIn.status).toBe(200);

    expectProblem(await request(app).get(`/v1/places/${INCOMPLETE_PLACE_ID}/reviews`), 'forbidden');
    expectProblem(await request(app).get('/v1/places/no-such-place/reviews'), 'not-found');
  });

  it('refuses a review without a check-in (403 check-in-required) and accepts one after check-in', async () => {
    const { app, clock } = makeTestApp();
    clock.set('2026-12-22T07:00:00Z');

    // Unauthenticated review is 401.
    expectProblem(
      await request(app)
        .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
        .send({ rating: 5, comment: 'Tuyệt vời' }),
      'unauthenticated',
    );

    // Without check-in: refused with 403 check-in-required.
    expectProblem(
      await request(app)
        .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
        .set('Authorization', `Bearer ${TOKENS.business}`)
        .send({ rating: 5, comment: 'Chưa đi nhưng đánh giá thử' }),
      'check-in-required',
    );

    // Verify no review was stored.
    const emptyReviews = await request(app).get(`/v1/places/${CHECKED_PLACE_ID}/reviews`);
    expect(emptyReviews.status).toBe(200);
    expect(emptyReviews.body).toEqual({
      items: [],
      averageRating: null,
      reviewCount: 0,
    });

    // Check in first.
    const checkIn = await request(app)
      .put(`/v1/me/check-ins/${CHECKED_PLACE_ID}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(checkIn.status).toBe(200);

    // Now review is accepted (201).
    clock.set('2026-12-22T07:30:00Z');
    const created = await request(app)
      .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
      .set('Authorization', `Bearer ${TOKENS.business}`)
      .send({ rating: 4, comment: '  Không gian yên tĩnh, rất đáng đi.  ' });
    expect(created.status).toBe(201);
    const parsedCreated = reviewShape.parse(created.body);
    expect(parsedCreated.rating).toBe(4);
    expect(parsedCreated.comment).toBe('Không gian yên tĩnh, rất đáng đi.');
    expect(parsedCreated.authorId).toBe('u-biz');
    expect(created.body).not.toHaveProperty('email');

    // Updating the same user's review returns 200.
    clock.set('2026-12-22T08:00:00Z');
    const updated = await request(app)
      .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
      .set('Authorization', `Bearer ${TOKENS.business}`)
      .send({ rating: 5, comment: '   ' });
    expect(updated.status).toBe(200);
    const parsedUpdated = reviewShape.parse(updated.body);
    expect(parsedUpdated.id).toBe(parsedCreated.id);
    expect(parsedUpdated.rating).toBe(5);
    expect(parsedUpdated.comment).toBeNull();
    expect(parsedUpdated.createdAt).toBe('2026-12-22T14:30:00+07:00');
    expect(parsedUpdated.updatedAt).toBe('2026-12-22T15:00:00+07:00');

    // Public GET returns the review and averageRating.
    const listed = await request(app).get(`/v1/places/${CHECKED_PLACE_ID}/reviews`);
    expect(listed.status).toBe(200);
    const listBody = listed.body as {
      reviewCount: number;
      averageRating: number | null;
      items: unknown[];
    };
    expect(listBody.reviewCount).toBe(1);
    expect(listBody.averageRating).toBe(5);
    expect(listBody.items).toHaveLength(1);
  });

  it('validates review body fields and rejects unsupported HTTP methods', async () => {
    const { app } = makeTestApp();
    // u-an is already checked in at ca-phe-den in fixtures.ts.
    const badRating = await request(app)
      .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ rating: 6, comment: 'Too high' });
    expectProblem(badRating, 'validation');
    expect(errorFields(badRating)).toContain('rating');

    const floatRating = await request(app)
      .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ rating: 3.5 });
    expectProblem(floatRating, 'validation');
    expect(errorFields(floatRating)).toContain('rating');

    const unknownField = await request(app)
      .post(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ rating: 5, extra: true });
    expectProblem(unknownField, 'validation');
    expect(errorFields(unknownField)).toContain('extra');

    const methodNotAllowed = await request(app)
      .delete(`/v1/places/${CHECKED_PLACE_ID}/reviews`)
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expectProblem(methodNotAllowed, 'method-not-allowed');
  });
});
