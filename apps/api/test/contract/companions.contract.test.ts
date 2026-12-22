// docs/contract/companions.md: opt-in, AI match score, block and report.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_USAGE,
  type ModelClient,
  type ModelGenerateRequest,
} from '../../src/plans/model-client.js';
import { makeTestApp } from '../support/app.js';
import { AN, BINH, putInterests, signedUp } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { TOKENS } from '../support/fixtures.js';

describe('docs/contract/companions.md', () => {
  it('requires authentication on every companion endpoint', async () => {
    const { app } = makeTestApp();
    expectProblem(await request(app).get('/v1/companions/settings'), 'unauthenticated');
    expectProblem(
      await request(app).put('/v1/companions/settings').send({ optIn: true }),
      'unauthenticated',
    );
    expectProblem(await request(app).get('/v1/companions'), 'unauthenticated');
    expectProblem(await request(app).get('/v1/companions/blocks'), 'unauthenticated');
    expectProblem(await request(app).post('/v1/companions/u-1/block'), 'unauthenticated');
    expectProblem(await request(app).delete('/v1/companions/u-1/block'), 'unauthenticated');
    expectProblem(
      await request(app).post('/v1/companions/u-1/report').send({ reason: 'spam' }),
      'unauthenticated',
    );
  });

  it('defaults optIn to false and validates PUT /v1/companions/settings', async () => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);

    const initial = await request(app)
      .get('/v1/companions/settings')
      .set('Authorization', `Bearer ${token}`);
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({ optIn: false });
    expect(initial.headers['cache-control']).toBe('no-store');

    const badType = await request(app)
      .put('/v1/companions/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({ optIn: 'yes' });
    expectProblem(badType, 'validation');

    const unknownField = await request(app)
      .put('/v1/companions/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({ optIn: true, extra: 1 });
    expectProblem(unknownField, 'validation');

    const updated = await request(app)
      .put('/v1/companions/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({ optIn: true });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ optIn: true });
  });

  it('lists only opted-in users, uses AI match scores without leaking PII, and supports block/report', async () => {
    const modelRequests: ModelGenerateRequest[] = [];
    const fakeModel: ModelClient = {
      model: 'fake-companion-model',
      generate(req) {
        modelRequests.push(req);
        return Promise.resolve({
          content: JSON.stringify({
            scores: [{ index: 0, score: 88, reason: 'Cùng yêu thích lịch sử và ẩm thực.' }],
          }),
          toolCalls: [],
          finishReason: 'stop',
          usage: EMPTY_USAGE,
          model: 'fake-companion-model',
        });
      },
    };

    const { app, stdout } = makeTestApp({ modelClient: fakeModel });
    const an = await signedUp(app, AN);
    const binh = await signedUp(app, BINH);
    await putInterests(app, an.token, { interests: ['history', 'street_food'] });
    await putInterests(app, binh.token, { interests: ['history'] });

    // Neither opted in yet -> empty list.
    const emptyRes = await request(app)
      .get('/v1/companions')
      .set('Authorization', `Bearer ${an.token}`);
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body).toEqual({ items: [] });

    // Binh opts in -> An sees Binh with AI score, no email leaked, and model never got name/email.
    await request(app)
      .put('/v1/companions/settings')
      .set('Authorization', `Bearer ${binh.token}`)
      .send({ optIn: true });

    const listRes = await request(app)
      .get('/v1/companions')
      .set('Authorization', `Bearer ${an.token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body).toEqual({
      items: [
        {
          userId: binh.account.id,
          displayName: binh.account.displayName,
          interests: ['history'],
          matchScore: 88,
          matchReason: 'Cùng yêu thích lịch sử và ẩm thực.',
          matchSource: 'ai',
        },
      ],
    });
    expect(JSON.stringify(listRes.body)).not.toContain(binh.account.email);
    expect(JSON.stringify(modelRequests)).not.toContain(binh.account.displayName);
    expect(JSON.stringify(modelRequests)).not.toContain(binh.account.email);
    expect(JSON.stringify(modelRequests)).not.toContain(an.account.displayName);
    expect(JSON.stringify(modelRequests)).not.toContain(an.account.email);

    // Report Binh -> 201, note is NOT in logs.
    const reportRes = await request(app)
      .post(`/v1/companions/${binh.account.id}/report`)
      .set('Authorization', `Bearer ${an.token}`)
      .send({ reason: 'spam', note: 'Private report note text' });
    expect(reportRes.status).toBe(201);
    expect(reportRes.body).toMatchObject({
      reporterId: an.account.id,
      reportedId: binh.account.id,
      reason: 'spam',
      note: 'Private report note text',
    });
    expect(stdout.join('\n')).not.toContain('Private report note text');

    // Admin can list companion reports; non-admin gets 403.
    const forbiddenOps = await request(app)
      .get('/v1/ops/companion-reports')
      .set('Authorization', `Bearer ${an.token}`);
    expectProblem(forbiddenOps, 'forbidden');

    const adminOps = await request(app)
      .get('/v1/ops/companion-reports')
      .set('Authorization', `Bearer ${TOKENS.admin}`);
    expect(adminOps.status).toBe(200);
    const adminBody = adminOps.body as { items: { id: string }[] };
    const reportBody = reportRes.body as { id: string };
    expect(adminBody.items).toHaveLength(1);
    expect(adminBody.items[0]?.id).toBe(reportBody.id);

    // Block Binh -> Binh disappears from An's list and appears in blocks.
    const blockRes = await request(app)
      .post(`/v1/companions/${binh.account.id}/block`)
      .set('Authorization', `Bearer ${an.token}`);
    expect(blockRes.status).toBe(204);

    const afterBlock = await request(app)
      .get('/v1/companions')
      .set('Authorization', `Bearer ${an.token}`);
    expect(afterBlock.body).toEqual({ items: [] });

    const blocksList = await request(app)
      .get('/v1/companions/blocks')
      .set('Authorization', `Bearer ${an.token}`);
    expect(blocksList.status).toBe(200);
    const blocksBody = blocksList.body as { items: { userId: string }[] };
    expect(blocksBody.items).toHaveLength(1);
    expect(blocksBody.items[0]?.userId).toBe(binh.account.id);

    // Unblock Binh -> Binh reappears.
    const unblockRes = await request(app)
      .delete(`/v1/companions/${binh.account.id}/block`)
      .set('Authorization', `Bearer ${an.token}`);
    expect(unblockRes.status).toBe(204);

    const afterUnblock = await request(app)
      .get('/v1/companions')
      .set('Authorization', `Bearer ${an.token}`);
    expect((afterUnblock.body as { items: unknown[] }).items).toHaveLength(1);
  });

  it('rejects self-block, self-report, unknown users, and wrong HTTP methods', async () => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);

    expectProblem(
      await request(app)
        .post(`/v1/companions/${an.account.id}/block`)
        .set('Authorization', `Bearer ${an.token}`),
      'validation',
    );
    expectProblem(
      await request(app)
        .post(`/v1/companions/${an.account.id}/report`)
        .set('Authorization', `Bearer ${an.token}`)
        .send({ reason: 'spam' }),
      'validation',
    );
    expectProblem(
      await request(app)
        .post('/v1/companions/no-such-user/block')
        .set('Authorization', `Bearer ${an.token}`),
      'not-found',
    );
    expectProblem(
      await request(app)
        .post('/v1/companions/no-such-user/report')
        .set('Authorization', `Bearer ${an.token}`)
        .send({ reason: 'spam' }),
      'not-found',
    );

    const badMethod = await request(app).post('/v1/companions');
    expectProblem(badMethod, 'method-not-allowed');
    expect(badMethod.headers.allow).toBe('GET');
  });
});
