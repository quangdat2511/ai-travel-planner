import type { Express } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPasswordResetMailer } from '../../src/auth/password-reset-email.js';
import { makeTestApp } from '../support/app.js';
import {
  AN,
  BINH,
  errorFields,
  expectSession,
  getMe,
  signIn,
  signedUp,
} from '../support/auth-contract.js';

const FORGOT = '/v1/auth/forgot-password';
const RESET = '/v1/auth/reset-password';
const CHANGE = '/v1/auth/change-password';
const NEW_PASSWORD = '  a new long password  ';
const VALID_TOKEN = 'a'.repeat(43);
const PROBLEMS = 'https://ai-travel-planner.example/problems/';

function setup() {
  const mailer = vi
    .fn<(email: string, token: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const fixture = makeTestApp({ passwordResetMailer: mailer });
  return { ...fixture, mailer };
}

function forgot(app: Express, email = AN.email) {
  return request(app).post(FORGOT).send({ email });
}

function reset(app: Express, token: string, newPassword = NEW_PASSWORD) {
  return request(app).post(RESET).send({ token, newPassword });
}

function change(
  app: Express,
  token: string,
  currentPassword = AN.password,
  newPassword = NEW_PASSWORD,
) {
  return request(app)
    .post(CHANGE)
    .auth(token, { type: 'bearer' })
    .send({ currentPassword, newPassword });
}

function sentToken(mailer: ReturnType<typeof setup>['mailer'], index = 0): string {
  const token = mailer.mock.calls[index]?.[1];
  if (token === undefined) throw new Error('Expected a reset email.');
  return token;
}

function expectProblem(response: request.Response, status: number, slug: string) {
  expect(response.status).toBe(status);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(response.body).toMatchObject({ type: PROBLEMS + slug, status });
  if (status === 401) expect(response.headers['www-authenticate']).toBe('Bearer');
}

describe('password management contract', () => {
  it('accepts a normalized email and gives the same empty reply for an unknown address', async () => {
    const { app, mailer } = setup();
    const existing = await signedUp(app, AN);
    const known = await forgot(app, '  AN@EXAMPLE.COM  ');
    const unknown = await forgot(app, 'unknown@example.com');
    for (const reply of [known, unknown]) {
      expect(reply.status).toBe(202);
      expect(reply.text).toBe('');
      expect(reply.headers['cache-control']).toBe('no-store');
      expect(reply.headers['set-cookie']).toBeUndefined();
    }
    expect(mailer.mock.calls).toEqual([[AN.email, expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)]]);
    await getMe(app, existing.token).expect(200);
  });

  it('does not wait for email delivery or expose provider errors', async () => {
    let rejectDelivery: (reason: Error) => void = () => {
      throw new Error('Delivery did not start.');
    };
    const delivery = new Promise<void>((_resolve, reject) => {
      rejectDelivery = reject;
    });
    const mailer = vi
      .fn<(email: string, token: string) => Promise<void>>()
      .mockReturnValue(delivery);
    const { app, logged } = makeTestApp({ passwordResetMailer: mailer });
    await signedUp(app, AN);
    await forgot(app).expect(202);
    rejectDelivery(new Error(`Provider echoed ${sentToken(mailer)}`));
    await vi.waitFor(() => {
      expect(logged).toEqual([null]);
    });
    await forgot(app).expect(202);
    expect(mailer).toHaveBeenCalledTimes(1);
  });

  it('reports disabled delivery identically for registered and unknown emails', async () => {
    const { app } = makeTestApp();
    await signedUp(app, AN);
    const known = await forgot(app);
    const unknown = await forgot(app, 'unknown@example.com');
    expectProblem(known, 503, 'password-recovery-unavailable');
    expect(known.body).toEqual(unknown.body);
  });

  it('logs the Resend status without logging the provider response or request', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('private provider response', { status: 403 }));
    const passwordResetMailer = createPasswordResetMailer(
      { publicOrigin: 'https://planner.example', from: 'sender@example.com', apiKey: 'test-key' },
      send,
    );
    const { app, logged } = makeTestApp({ passwordResetMailer });
    await signedUp(app, AN);
    const response = await forgot(app).expect(202);
    expect(response.text).toBe('');
    await vi.waitFor(() => {
      expect(logged).toEqual([{ resendStatus: 403 }]);
    });
  });

  it('issues one token during the cooldown and replaces it at five minutes', async () => {
    const { app, clock, mailer } = setup();
    await signedUp(app, AN);
    await Promise.all([forgot(app).expect(202), forgot(app).expect(202)]);
    clock.advance(5 * 60_000 - 1);
    await forgot(app).expect(202);
    expect(mailer).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await forgot(app).expect(202);
    expect(mailer).toHaveBeenCalledTimes(2);
    expectProblem(await reset(app, sentToken(mailer)), 400, 'invalid-reset-token');
    await reset(app, sentToken(mailer, 1)).expect(204);
  });

  it('rejects the token at its expiry and gives the same reply for an unknown token', async () => {
    const { app, clock, mailer } = setup();
    const existing = await signedUp(app, AN);
    await forgot(app).expect(202);
    clock.advance(30 * 60_000);
    const expired = await reset(app, sentToken(mailer));
    expectProblem(expired, 400, 'invalid-reset-token');
    expect(expired.body).toEqual((await reset(app, VALID_TOKEN)).body);
    await getMe(app, existing.token).expect(200);
  });

  it('sets the new password once even under concurrent reset requests and revokes only its account', async () => {
    const { app, clock, mailer } = setup();
    const agent = request.agent(app);
    await agent.post('/v1/auth/sign-up').send(AN).expect(201);
    const otherSession = expectSession(
      await signIn(app, { email: AN.email, password: AN.password }),
      200,
    );
    const otherAccount = await signedUp(app, BINH);
    await forgot(app).expect(202);
    clock.advance(30 * 60_000 - 1);
    const token = sentToken(mailer);
    const replies = await Promise.all([reset(app, token), reset(app, token)]);
    expect(replies.map(({ status }) => status).sort()).toEqual([204, 400]);
    const success = replies.find(({ status }) => status === 204);
    expect(success?.text).toBe('');
    expect(success?.headers['cache-control']).toBe('no-store');
    expectProblem(await reset(app, token), 400, 'invalid-reset-token');
    await agent.get('/v1/me').expect(401);
    await getMe(app, otherSession.token).expect(401);
    await getMe(app, otherAccount.token).expect(200);
    await signIn(app, { email: AN.email, password: AN.password }).expect(401);
    await signIn(app, { email: AN.email, password: NEW_PASSWORD.trim() }).expect(401);
    await signIn(app, { email: AN.email, password: NEW_PASSWORD }).expect(200);
  });

  it('requires the current password and revokes all sessions and reset links after change', async () => {
    const { app, mailer } = setup();
    const agent = request.agent(app);
    await agent.post('/v1/auth/sign-up').send(AN).expect(201);
    const otherSession = expectSession(
      await signIn(app, { email: AN.email, password: AN.password }),
      200,
    );
    const otherAccount = await signedUp(app, BINH);
    await forgot(app).expect(202);
    const wrong = await change(app, otherSession.token, 'wrong current password');
    expectProblem(wrong, 401, 'invalid-current-password');
    await getMe(app, otherSession.token).expect(200);
    const changed = await agent
      .post(CHANGE)
      .send({ currentPassword: AN.password, newPassword: NEW_PASSWORD });
    expect(changed.status).toBe(204);
    expect(changed.headers['cache-control']).toBe('no-store');
    expect(changed.headers['set-cookie']).toEqual([
      expect.stringMatching(/^atp_session=;.*HttpOnly/),
      expect.stringMatching(/^atp_logged_in=;/),
    ]);
    await agent.get('/v1/me').expect(401);
    await getMe(app, otherSession.token).expect(401);
    await getMe(app, otherAccount.token).expect(200);
    expectProblem(await reset(app, sentToken(mailer)), 400, 'invalid-reset-token');
    await signIn(app, { email: AN.email, password: AN.password }).expect(401);
    await signIn(app, { email: AN.email, password: NEW_PASSWORD }).expect(200);
  });

  it('rejects password changes without a valid session', async () => {
    const { app, clock } = setup();
    const session = await signedUp(app, AN);
    expectProblem(await request(app).post(CHANGE).send({}), 401, 'unauthenticated');
    clock.advance(7 * 24 * 60 * 60_000);
    expectProblem(await change(app, session.token), 401, 'unauthenticated');
  });

  it.each([FORGOT, RESET, CHANGE])('rejects unsupported methods at %s', async (path) => {
    const { app } = setup();
    const response = await request(app).get(path);
    expectProblem(response, 405, 'method-not-allowed');
    expect(response.headers.allow).toBe('POST');
  });

  it.each([
    { path: FORGOT, body: { email: 'invalid', userId: 'u-binh' }, fields: ['email', 'userId'] },
    {
      path: RESET,
      body: { token: 'malformed', newPassword: 'short' },
      fields: ['newPassword', 'token'],
    },
    {
      path: RESET,
      body: { token: VALID_TOKEN, newPassword: 'x'.repeat(129) },
      fields: ['newPassword'],
    },
    {
      path: RESET,
      body: { token: `${VALID_TOKEN.slice(1)}\n`, newPassword: NEW_PASSWORD },
      fields: ['token'],
    },
    {
      path: CHANGE,
      body: { currentPassword: 42, userId: 'u-binh' },
      fields: ['currentPassword', 'newPassword', 'userId'],
    },
    { path: FORGOT, body: ['an@example.com'], fields: ['body'] },
    { path: RESET, body: { newPassword: 'x'.repeat(11_000) }, fields: ['body'] },
  ])('validates the JSON body at $path', async ({ path, body, fields }) => {
    const { app, mailer } = setup();
    const session = await signedUp(app, AN);
    const response = await request(app)
      .post(path)
      .auth(session.token, { type: 'bearer' })
      .send(body);
    expectProblem(response, 400, 'validation');
    expect(errorFields(response)).toEqual(fields);
    expect(mailer).not.toHaveBeenCalled();
    await getMe(app, session.token).expect(200);
  });
});
