// docs/contract/posts.md: travel moments, admin-approved business ads, likes and comments.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeTestApp } from '../support/app.js';
import { errorFields } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { TOKENS } from '../support/fixtures.js';

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?\+07:00$/;

const postShape = z
  .object({
    id: z.string().min(1),
    kind: z.enum(['moment', 'ad']),
    status: z.enum(['pending', 'approved', 'rejected']),
    authorId: z.string().min(1),
    authorDisplayName: z.string().min(1),
    authorRole: z.enum(['traveler', 'business', 'admin']),
    content: z.string().min(1),
    placeId: z.string().nullable(),
    placeName: z.string().nullable(),
    photoUrl: z.string().nullable(),
    likeCount: z.int().min(0),
    commentCount: z.int().min(0),
    likedByMe: z.boolean(),
    reviewedAt: z.string().regex(INSTANT).nullable(),
    rejectionReason: z.string().nullable(),
    createdAt: z.string().regex(INSTANT),
  })
  .strict();

const commentShape = z
  .object({
    id: z.string().min(1),
    postId: z.string().min(1),
    authorId: z.string().min(1),
    authorDisplayName: z.string().min(1),
    authorRole: z.enum(['traveler', 'business', 'admin']),
    content: z.string().min(1),
    createdAt: z.string().regex(INSTANT),
  })
  .strict();

const postListShape = z.object({ items: z.array(postShape) }).strict();
const commentListShape = z.object({ items: z.array(commentShape) }).strict();

const CHECKED_PLACE_ID = 'ca-phe-den';
const INCOMPLETE_PLACE_ID = 'quan-chua-co-menu';

describe('posts, business ads, likes and comments contract', () => {
  it('lets a member publish a travel moment immediately and hides author emails', async () => {
    const { app, clock } = makeTestApp();
    clock.set('2026-12-23T12:00:00Z');

    const created = await request(app)
      .post('/v1/posts')
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({
        content: 'Buổi sáng ở quán cà phê rất yên tĩnh.',
        placeId: CHECKED_PLACE_ID,
        photoUrl: 'https://example.com/morning.jpg',
      });

    expect(created.status).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const post = postShape.parse(created.body);
    expect(post.kind).toBe('moment');
    expect(post.status).toBe('approved');
    expect(post.authorId).toBe('u-an');
    expect(post.placeId).toBe(CHECKED_PLACE_ID);
    expect(post.placeName).not.toBeNull();
    expect(post.photoUrl).toBe('https://example.com/morning.jpg');
    expect(post.likeCount).toBe(0);
    expect(post.commentCount).toBe(0);
    expect(JSON.stringify(created.body)).not.toContain('@');

    // Public feed shows the moment immediately.
    const feed = await request(app).get('/v1/posts');
    expect(feed.status).toBe(200);
    const feedBody = postListShape.parse(feed.body);
    expect(feedBody.items).toHaveLength(1);
    expect(feedBody.items[0]?.id).toBe(post.id);
  });

  it('requires business role for ads, keeps ads pending until admin approves, and supports rejection', async () => {
    const { app, clock } = makeTestApp();
    clock.set('2026-12-23T12:00:00Z');

    // Traveler and admin cannot submit an ad.
    expectProblem(
      await request(app)
        .post('/v1/posts')
        .set('Authorization', `Bearer ${TOKENS.an}`)
        .send({ kind: 'ad', content: 'Quảng cáo trái phép' }),
      'forbidden',
    );
    expectProblem(
      await request(app)
        .post('/v1/posts')
        .set('Authorization', `Bearer ${TOKENS.admin}`)
        .send({ kind: 'ad', content: 'Admin không đăng quảng cáo' }),
      'forbidden',
    );

    // Business submits an ad -> starts pending.
    const adRes = await request(app)
      .post('/v1/posts')
      .set('Authorization', `Bearer ${TOKENS.business}`)
      .send({
        kind: 'ad',
        content: 'Giảm 20% cà phê sáng cuối tuần này!',
        placeId: CHECKED_PLACE_ID,
      });
    expect(adRes.status).toBe(201);
    const ad = postShape.parse(adRes.body);
    expect(ad.kind).toBe('ad');
    expect(ad.status).toBe('pending');
    expect(ad.authorRole).toBe('business');

    // Public feed does NOT show pending ads.
    const publicBefore = await request(app).get('/v1/posts');
    expect(publicBefore.status).toBe(200);
    expect(postListShape.parse(publicBefore.body).items).toEqual([]);

    // Non-author traveler cannot fetch pending ad by id, like it, or comment on it.
    expectProblem(
      await request(app).get(`/v1/posts/${ad.id}`).set('Authorization', `Bearer ${TOKENS.an}`),
      'not-found',
    );
    expectProblem(
      await request(app).put(`/v1/posts/${ad.id}/like`).set('Authorization', `Bearer ${TOKENS.an}`),
      'not-found',
    );
    expectProblem(
      await request(app)
        .post(`/v1/posts/${ad.id}/comments`)
        .set('Authorization', `Bearer ${TOKENS.an}`)
        .send({ content: 'Bình luận thử' }),
      'not-found',
    );

    // Business author can view their own pending ad via mine=true and by id.
    const mine = await request(app)
      .get('/v1/posts?mine=true')
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(mine.status).toBe(200);
    expect(postListShape.parse(mine.body).items.map((item) => item.id)).toEqual([ad.id]);

    const ownGet = await request(app)
      .get(`/v1/posts/${ad.id}`)
      .set('Authorization', `Bearer ${TOKENS.business}`);
    expect(ownGet.status).toBe(200);

    // Non-admin cannot list pending posts or approve/reject.
    expectProblem(
      await request(app)
        .get('/v1/posts?status=pending')
        .set('Authorization', `Bearer ${TOKENS.an}`),
      'forbidden',
    );
    expectProblem(
      await request(app)
        .post(`/v1/posts/${ad.id}/approve`)
        .set('Authorization', `Bearer ${TOKENS.business}`),
      'forbidden',
    );
    expectProblem(
      await request(app)
        .post(`/v1/posts/${ad.id}/reject`)
        .set('Authorization', `Bearer ${TOKENS.an}`)
        .send({ reason: 'Không hợp lệ' }),
      'forbidden',
    );

    // Admin lists pending posts.
    const pendingList = await request(app)
      .get('/v1/posts?status=pending')
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expect(pendingList.status).toBe(200);
    expect(postListShape.parse(pendingList.body).items.map((item) => item.id)).toEqual([ad.id]);

    // Admin rejects with a reason first, then approves.
    clock.set('2026-12-23T12:10:00Z');
    const rejected = await request(app)
      .post(`/v1/posts/${ad.id}/reject`)
      .set('Authorization', `Bearer ${TOKENS.admin}`)
      .send({ reason: 'Thiếu thông tin khuyến mãi.' });
    expect(rejected.status).toBe(200);
    const rejectedPost = postShape.parse(rejected.body);
    expect(rejectedPost.status).toBe('rejected');
    expect(rejectedPost.rejectionReason).toBe('Thiếu thông tin khuyến mãi.');
    expect(rejectedPost.reviewedAt).toBe('2026-12-23T19:10:00+07:00');

    // Still hidden from public feed when rejected.
    const publicWhileRejected = await request(app).get('/v1/posts');
    expect(postListShape.parse(publicWhileRejected.body).items).toEqual([]);

    // Admin approves the ad -> now visible in public feed.
    clock.set('2026-12-23T12:20:00Z');
    const approved = await request(app)
      .post(`/v1/posts/${ad.id}/approve`)
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expect(approved.status).toBe(200);
    const approvedPost = postShape.parse(approved.body);
    expect(approvedPost.status).toBe('approved');
    expect(approvedPost.rejectionReason).toBeNull();
    expect(approvedPost.reviewedAt).toBe('2026-12-23T19:20:00+07:00');

    const publicAfter = await request(app).get('/v1/posts?kind=ad');
    expect(publicAfter.status).toBe(200);
    expect(postListShape.parse(publicAfter.body).items.map((item) => item.id)).toEqual([ad.id]);
  });

  it('rejects approving or rejecting a moment post with 409 invalid-post-state', async () => {
    const { app } = makeTestApp();
    const moment = await request(app)
      .post('/v1/posts')
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ content: 'Khoảnh khắc bình thường' });
    expect(moment.status).toBe(201);
    const momentPost = postShape.parse(moment.body);

    expectProblem(
      await request(app)
        .post(`/v1/posts/${momentPost.id}/approve`)
        .set('Authorization', `Bearer ${TOKENS.admin}`),
      'invalid-post-state',
    );
    expectProblem(
      await request(app)
        .post(`/v1/posts/${momentPost.id}/reject`)
        .set('Authorization', `Bearer ${TOKENS.admin}`),
      'invalid-post-state',
    );
  });

  it('supports idempotent likes and chronological comments on approved posts', async () => {
    const { app, clock } = makeTestApp();
    clock.set('2026-12-23T12:00:00Z');

    const created = await request(app)
      .post('/v1/posts')
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ content: 'Góc phố Quận 1 buổi chiều.' });
    const postId = postShape.parse(created.body).id;

    // Anonymous cannot like or comment.
    expectProblem(await request(app).put(`/v1/posts/${postId}/like`), 'unauthenticated');
    expectProblem(
      await request(app).post(`/v1/posts/${postId}/comments`).send({ content: 'Đẹp quá' }),
      'unauthenticated',
    );

    // An likes twice (idempotent) and Linh likes once.
    const like1 = await request(app)
      .put(`/v1/posts/${postId}/like`)
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expect(like1.status).toBe(200);
    expect(like1.body).toEqual({ postId, likedByMe: true, likeCount: 1 });

    const like1Again = await request(app)
      .put(`/v1/posts/${postId}/like`)
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expect(like1Again.status).toBe(200);
    expect(like1Again.body).toEqual({ postId, likedByMe: true, likeCount: 1 });

    const like2 = await request(app)
      .put(`/v1/posts/${postId}/like`)
      .set('Authorization', `Bearer ${TOKENS.linh}`);
    expect(like2.status).toBe(200);
    expect(like2.body).toEqual({ postId, likedByMe: true, likeCount: 2 });

    // Unlike is idempotent.
    const unlike1 = await request(app)
      .delete(`/v1/posts/${postId}/like`)
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expect(unlike1.status).toBe(200);
    expect(unlike1.body).toEqual({ postId, likedByMe: false, likeCount: 1 });

    const unlikeAgain = await request(app)
      .delete(`/v1/posts/${postId}/like`)
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expect(unlikeAgain.status).toBe(200);
    expect(unlikeAgain.body).toEqual({ postId, likedByMe: false, likeCount: 1 });

    // Comments are returned oldest first.
    clock.set('2026-12-23T12:05:00Z');
    const c1 = await request(app)
      .post(`/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${TOKENS.linh}`)
      .send({ content: 'Bình luận đầu tiên' });
    expect(c1.status).toBe(201);
    expect(commentShape.parse(c1.body).content).toBe('Bình luận đầu tiên');

    clock.set('2026-12-23T12:06:00Z');
    const c2 = await request(app)
      .post(`/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ content: 'Cảm ơn bạn!' });
    expect(c2.status).toBe(201);

    const list = await request(app).get(`/v1/posts/${postId}/comments`);
    expect(list.status).toBe(200);
    expect(commentListShape.parse(list.body).items.map((c) => c.content)).toEqual([
      'Bình luận đầu tiên',
      'Cảm ơn bạn!',
    ]);

    // Post detail reflects likeCount, commentCount, and likedByMe per viewer.
    const asLinh = await request(app)
      .get(`/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${TOKENS.linh}`);
    const linhPost = postShape.parse(asLinh.body);
    expect(linhPost.likeCount).toBe(1);
    expect(linhPost.commentCount).toBe(2);
    expect(linhPost.likedByMe).toBe(true);

    const asAn = await request(app)
      .get(`/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${TOKENS.an}`);
    expect(postShape.parse(asAn.body).likedByMe).toBe(false);
  });

  it('validates input fields, place visibility, deletion permissions, and methods', async () => {
    const { app } = makeTestApp();

    // Validation errors on create.
    const invalid = await request(app)
      .post('/v1/posts')
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({
        kind: 'invalid',
        content: '   ',
        photoUrl: 'http://insecure.example.com/a.jpg',
        extra: true,
      });
    expectProblem(invalid, 'validation');
    expect(errorFields(invalid)).toEqual(['content', 'extra', 'kind', 'photoUrl']);

    // Incomplete place forbidden for non-admin.
    expectProblem(
      await request(app)
        .post('/v1/posts')
        .set('Authorization', `Bearer ${TOKENS.an}`)
        .send({ content: 'Thử địa điểm chưa đủ thông tin', placeId: INCOMPLETE_PLACE_ID }),
      'forbidden',
    );

    // Unknown place -> 404.
    expectProblem(
      await request(app)
        .post('/v1/posts')
        .set('Authorization', `Bearer ${TOKENS.an}`)
        .send({ content: 'Địa điểm không tồn tại', placeId: 'khong-ton-tai' }),
      'not-found',
    );

    // Only author or admin can delete.
    const created = await request(app)
      .post('/v1/posts')
      .set('Authorization', `Bearer ${TOKENS.an}`)
      .send({ content: 'Bài sẽ bị xoá' });
    const postId = postShape.parse(created.body).id;

    expectProblem(
      await request(app)
        .delete(`/v1/posts/${postId}`)
        .set('Authorization', `Bearer ${TOKENS.linh}`),
      'forbidden',
    );

    const deleted = await request(app)
      .delete(`/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expect(deleted.status).toBe(204);

    expectProblem(await request(app).get(`/v1/posts/${postId}`), 'not-found');

    // Method not allowed.
    expectProblem(await request(app).patch('/v1/posts'), 'method-not-allowed');
  });
});
