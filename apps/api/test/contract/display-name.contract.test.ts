import type { Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../support/app.js';
import {
  AN,
  BINH,
  errorFields,
  expectAccount,
  expectSession,
  getMe,
  putInterests,
  signIn,
  signedUp,
} from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { expectGroup, getGroup, world } from '../support/groups-contract.js';

const PATH = '/v1/me/display-name';

function putName(app: Express, token: string, body: unknown) {
  return request(app)
    .put(PATH)
    .auth(token, { type: 'bearer' })
    .send(body as object);
}

describe('PUT /v1/me/display-name', () => {
  it('updates the caller and group views while preserving other account fields and sessions', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    const second = expectSession(
      await signIn(app, { email: AN.email, password: AN.password }),
      200,
    );
    const before = expectAccount(await putInterests(app, an.token, { interests: ['history'] }));
    const updated = expectAccount(
      await putName(app, an.token, { displayName: '  Nguyễn An 🌿  ' }),
    );

    expect(updated).toEqual({ ...before, displayName: 'Nguyễn An 🌿' });
    expect(expectAccount(await getMe(app, an.token))).toEqual(updated);
    expect(expectAccount(await getMe(app, second.token))).toEqual(updated);
    expect(expectAccount(await getMe(app, binh.token))).toEqual(binh.account);
    expect(
      expectSession(await signIn(app, { email: AN.email, password: AN.password }), 200).account,
    ).toEqual(updated);
    expect(expectGroup(await getGroup(app, binh.token, group.id)).members).toEqual(
      group.members.map((member) =>
        member.userId === an.account.id ? { ...member, displayName: updated.displayName } : member,
      ),
    );
  });

  it('supports cookie authentication and an existing display name on a different account', async () => {
    const { app } = makeTestApp();
    const agent = request.agent(app);
    await agent.post('/v1/auth/sign-up').send(AN).expect(201);
    const binh = await signedUp(app, BINH);

    const result = expectAccount(await agent.put(PATH).send({ displayName: BINH.displayName }));
    expect(result.displayName).toBe(BINH.displayName);
    expect(result.id).not.toBe(binh.account.id);
    expect(expectAccount(await agent.get('/v1/me'))).toEqual(result);
  });

  it('counts Unicode code points and accepts the 60-character limit', async () => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);
    const displayName = '🌿'.repeat(60);
    expect(expectAccount(await putName(app, token, { displayName })).displayName).toBe(displayName);
  });

  it.each([
    { description: 'missing name', body: {}, fields: ['displayName'] },
    { description: 'non-string name', body: { displayName: 42 }, fields: ['displayName'] },
    { description: 'whitespace only', body: { displayName: '   ' }, fields: ['displayName'] },
    {
      description: '61 characters',
      body: { displayName: '🌿'.repeat(61) },
      fields: ['displayName'],
    },
    { description: 'NUL', body: { displayName: 'An\0' }, fields: ['displayName'] },
    {
      description: 'unpaired surrogate',
      body: { displayName: 'An\ud800' },
      fields: ['displayName'],
    },
    {
      description: 'extra fields',
      body: { displayName: 'An mới', userId: 'u-binh', role: 'admin' },
      fields: ['role', 'userId'],
    },
    { description: 'non-object body', body: ['An'], fields: ['body'] },
  ])('rejects $description without changing the account', async ({ body, fields }) => {
    const { app } = makeTestApp();
    const { token, account } = await signedUp(app, AN);
    const response = await putName(app, token, body);
    expectProblem(response, 'validation');
    expect(errorFields(response)).toEqual(fields);
    expect(expectAccount(await getMe(app, token))).toEqual(account);
  });

  it('checks the session before an invalid body and rejects expired sessions', async () => {
    const { app, clock } = makeTestApp();
    const { token } = await signedUp(app, AN);
    const anonymous = await request(app).put(PATH).type('json').send('{');
    expectProblem(anonymous, 'unauthenticated');
    expect(anonymous.headers['www-authenticate']).toBe('Bearer');

    clock.advance(7 * 24 * 3_600_000);
    expectProblem(await putName(app, token, { displayName: 'An mới' }), 'unauthenticated');
  });

  it('advertises PUT as the allowed method', async () => {
    const { app } = makeTestApp();
    const response = await request(app).get(PATH);
    expectProblem(response, 'method-not-allowed');
    expect(response.headers.allow).toBe('PUT');
  });
});
