// docs/contract/auth.md: sign-up, sign-in, sign-out, GET /v1/me and PUT /v1/me/interests.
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
  signedUp,
  signIn,
  signOut,
  signUp,
} from '../support/auth-contract.js';
import { expectPage, expectProblem, INTERESTS } from '../support/contract.js';

const DAY_MS = 24 * 3_600_000;

describe('4.1 POST /v1/auth/sign-up', () => {
  it('makes a traveler account and its first session', async () => {
    const { app } = makeTestApp();
    const session = expectSession(await signUp(app, AN), 201);

    expect(session.account).toEqual({
      id: session.account.id,
      email: 'an@example.com',
      displayName: 'An',
      role: 'traveler',
      interests: [],
      createdAt: '2026-11-28T14:00:00+07:00',
    });
    expect(session.expiresAt).toBe('2026-12-05T14:00:00+07:00');
  });

  it('never returns the password or a hash of it', async () => {
    const { app } = makeTestApp();
    const res = await signUp(app, AN);

    expectSession(res, 201);
    expect(JSON.stringify(res.body)).not.toContain(AN.password);
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash|scrypt/i);
  });

  it('removes the spaces around the email and the name, and makes the email lowercase', async () => {
    const { app } = makeTestApp();
    const session = expectSession(
      await signUp(app, { ...AN, email: '  An@Example.COM ', displayName: '  An  ' }),
      201,
    );

    expect(session.account.email).toBe('an@example.com');
    expect(session.account.displayName).toBe('An');
  });

  it('keeps the password as it is, with its spaces', async () => {
    const { app } = makeTestApp();
    await signedUp(app, { ...AN, password: '  spaced pass phrase  ' });

    expectProblem(
      await signIn(app, { email: AN.email, password: 'spaced pass phrase' }),
      'invalid-credentials',
    );
    expectSession(await signIn(app, { email: AN.email, password: '  spaced pass phrase  ' }), 200);
  });

  it('refuses an email that another account has, whatever the letter case', async () => {
    const { app } = makeTestApp();
    await signedUp(app, AN);

    expectProblem(await signUp(app, { ...BINH, email: AN.email }), 'email-taken');
    expectProblem(await signUp(app, { ...BINH, email: 'AN@example.COM' }), 'email-taken');
  });

  const longEmail = (length: number): string => {
    const domain = `${'b'.repeat(63)}.${'c'.repeat(63)}.vn`;
    return `${'a'.repeat(length - domain.length - 1)}@${domain}`;
  };

  it.each([
    ['an empty body', {}, ['displayName', 'email', 'password']],
    ['an email without @', { ...AN, email: 'not-an-email' }, ['email']],
    ['an email of 255 characters', { ...AN, email: longEmail(255) }, ['email']],
    ['an email that is not a string', { ...AN, email: 42 }, ['email']],
    ['a password of 7 characters', { ...AN, password: 'x'.repeat(7) }, ['password']],
    ['a password of 129 characters', { ...AN, password: 'x'.repeat(129) }, ['password']],
    ['a password that is not a string', { ...AN, password: 12345678 }, ['password']],
    ['a name of spaces only', { ...AN, displayName: '   ' }, ['displayName']],
    ['a name of 61 characters', { ...AN, displayName: 'n'.repeat(61) }, ['displayName']],
    ['a role', { ...AN, role: 'admin' }, ['role']],
    ['a user id', { ...AN, id: 'u-admin' }, ['id']],
  ])('refuses %s, and names each wrong field', async (_name, body, fields) => {
    const { app } = makeTestApp();
    const res = await signUp(app, body);

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(fields);
  });

  it('makes no account when it refuses a sign-up', async () => {
    const { app } = makeTestApp();
    expectProblem(await signUp(app, { ...AN, role: 'admin' }), 'validation');

    expectProblem(
      await signIn(app, { email: AN.email, password: AN.password }),
      'invalid-credentials',
    );
    expect((await signedUp(app, AN)).account.role).toBe('traveler');
  });

  it.each([
    ['an email of 254 characters', { email: longEmail(254) }],
    ['a password of 8 characters', { password: 'x'.repeat(8) }],
    ['a password of 128 characters', { password: 'x'.repeat(128) }],
    ['a name of 60 characters', { displayName: 'n'.repeat(60) }],
    ['a name with Vietnamese letters', { displayName: 'Nguyễn Thị Bình' }],
  ])('accepts %s', async (_name, change) => {
    const { app } = makeTestApp();
    expectSession(await signUp(app, { ...AN, ...change }), 201);
  });

  it('refuses a body that is not a JSON object', async () => {
    const { app } = makeTestApp();
    const cases = [
      request(app)
        .post('/v1/auth/sign-up')
        .set('Content-Type', 'application/json')
        .send('{"email": '),
      request(app).post('/v1/auth/sign-up').send([AN]),
      request(app).post('/v1/auth/sign-up').type('form').send(AN),
      request(app)
        .post('/v1/auth/sign-up')
        .send({ ...AN, displayName: 'n'.repeat(11_000) }),
    ];
    for (const res of await Promise.all(cases)) {
      expectProblem(res, 'validation');
      expect(errorFields(res)).toEqual(['body']);
    }
  });
});

describe('4.2 POST /v1/auth/sign-in', () => {
  it('signs in with the email and the password of the sign-up, in a new session', async () => {
    const { app } = makeTestApp();
    const first = await signedUp(app, AN);
    const second = expectSession(
      await signIn(app, { email: AN.email, password: AN.password }),
      200,
    );

    expect(second.token).not.toBe(first.token);
    expect(second.account).toEqual(first.account);
  });

  it('accepts the email in any letter case, with spaces around it', async () => {
    const { app } = makeTestApp();
    await signedUp(app, AN);
    expectSession(await signIn(app, { email: ' AN@EXAMPLE.com ', password: AN.password }), 200);
  });

  it('answers a wrong password and an unknown email in the same way', async () => {
    const { app } = makeTestApp();
    await signedUp(app, AN);

    const wrongPassword = await signIn(app, { email: AN.email, password: 'not the password' });
    const unknownEmail = await signIn(app, { email: 'nobody@example.com', password: AN.password });

    expectProblem(wrongPassword, 'invalid-credentials');
    expectProblem(unknownEmail, 'invalid-credentials');
    expect(wrongPassword.headers['www-authenticate']).toBe('Bearer');
    expect(unknownEmail.headers['www-authenticate']).toBe('Bearer');
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(JSON.stringify(wrongPassword.body)).not.toContain('not the password');
  });

  it('keeps the earlier sessions working', async () => {
    const { app } = makeTestApp();
    const first = await signedUp(app, AN);
    const second = expectSession(
      await signIn(app, { email: AN.email, password: AN.password }),
      200,
    );

    expectAccount(await getMe(app, first.token));
    expectAccount(await getMe(app, second.token));
  });

  it.each([
    ['a missing password', { email: AN.email }, ['password']],
    ['an email that is not a string', { email: 1, password: AN.password }, ['email']],
    [
      'another field',
      { email: AN.email, password: AN.password, displayName: 'An' },
      ['displayName'],
    ],
  ])('refuses %s', async (_name, body, fields) => {
    const { app } = makeTestApp();
    await signedUp(app, AN);
    const res = await signIn(app, body);

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(fields);
  });
});

describe('4.3 POST /v1/auth/sign-out', () => {
  it('ends the session of the token only', async () => {
    const { app } = makeTestApp();
    const first = await signedUp(app, AN);
    const second = expectSession(
      await signIn(app, { email: AN.email, password: AN.password }),
      200,
    );

    const res = await signOut(app, first.token);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(res.headers['cache-control']).toBe('no-store');

    expectProblem(await getMe(app, first.token), 'unauthenticated');
    expectProblem(await signOut(app, first.token), 'unauthenticated');
    expectAccount(await getMe(app, second.token));
  });

  it('needs a valid token', async () => {
    const { app } = makeTestApp();
    const none = await signOut(app);
    expectProblem(none, 'unauthenticated');
    expect(none.headers['www-authenticate']).toBe('Bearer');
    expectProblem(await signOut(app, 'not-a-token'), 'unauthenticated');
  });
});

describe('4.4 GET /v1/me', () => {
  it('returns the account of the caller, and never another account', async () => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);
    const binh = await signedUp(app, BINH);

    const meAn = await getMe(app, an.token);
    const meBinh = await getMe(app, binh.token);

    expect(expectAccount(meAn)).toEqual(an.account);
    expect(expectAccount(meBinh)).toEqual(binh.account);
    expect(an.account.id).not.toBe(binh.account.id);
    expect(JSON.stringify(meAn.body)).not.toContain(BINH.email);
    expect(JSON.stringify(meBinh.body)).not.toContain(AN.email);
  });

  it('refuses a request without a token, or with a token that is not valid', async () => {
    const { app } = makeTestApp();
    expectProblem(await getMe(app), 'unauthenticated');
    expectProblem(await getMe(app, 'not-a-token'), 'unauthenticated');
    expectProblem(
      await request(app).get('/v1/me').set('Authorization', 'Basic YW46cGFzcw=='),
      'unauthenticated',
    );
  });

  it('refuses a token from the instant of expiresAt', async () => {
    const { app, clock } = makeTestApp();
    const session = await signedUp(app, AN);

    clock.advance(7 * DAY_MS - 1);
    expectAccount(await getMe(app, session.token));
    clock.advance(1);
    expectProblem(await getMe(app, session.token), 'unauthenticated');
  });
});

describe('4.5 PUT /v1/me/interests', () => {
  it('replaces the interests, in the order of the request', async () => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);

    const res = await putInterests(app, token, { interests: ['street_food', 'history'] });
    expect(expectAccount(res).interests).toEqual(['street_food', 'history']);
    expect(expectAccount(await getMe(app, token)).interests).toEqual(['street_food', 'history']);

    const cleared = await putInterests(app, token, { interests: [] });
    expect(expectAccount(cleared).interests).toEqual([]);
  });

  it('accepts every value of the list', async () => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);
    const res = await putInterests(app, token, { interests: [...INTERESTS] });
    expect(expectAccount(res).interests).toEqual([...INTERESTS]);
  });

  it('changes the account of the caller only', async () => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);
    const binh = await signedUp(app, BINH);

    expectAccount(await putInterests(app, an.token, { interests: ['cafe'] }));
    expect(expectAccount(await getMe(app, binh.token)).interests).toEqual([]);
  });

  it('names each value that is outside the list or is a duplicate', async () => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);
    const res = await putInterests(app, token, {
      interests: ['history', 'sushi', 'history', 3, 'cafe'],
    });

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(['interests[1]', 'interests[2]', 'interests[3]']);
    expect(expectAccount(await getMe(app, token)).interests).toEqual([]);
  });

  it.each([
    ['an empty body', {}, ['interests']],
    ['a string instead of an array', { interests: 'history' }, ['interests']],
    ['a user id', { interests: [], userId: 'u-linh' }, ['userId']],
  ])('refuses %s', async (_name, body, fields) => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);
    const res = await putInterests(app, token, body);

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(fields);
  });

  it('needs a valid token', async () => {
    const { app } = makeTestApp();
    expectProblem(await putInterests(app, undefined, { interests: [] }), 'unauthenticated');
    expectProblem(await putInterests(app, 'not-a-token', { interests: [] }), 'unauthenticated');
  });
});

describe('4.6 other methods', () => {
  it.each([
    ['get', '/v1/auth/sign-up', 'POST'],
    ['get', '/v1/auth/sign-in', 'POST'],
    ['delete', '/v1/auth/sign-out', 'POST'],
    ['post', '/v1/me', 'GET, HEAD'],
    ['delete', '/v1/me', 'GET, HEAD'],
    ['get', '/v1/me/interests', 'PUT'],
    ['post', '/v1/me/interests', 'PUT'],
  ] as const)('%s %s gets 405 with Allow: %s', async (method, path, allow) => {
    const { app } = makeTestApp();
    const res = await request(app)[method](path);

    expectProblem(res, 'method-not-allowed');
    expect(res.headers.allow).toBe(allow);
  });
});

describe('the session on other endpoints', () => {
  it('lets GET /v1/places know the caller', async () => {
    const { app } = makeTestApp();
    const { token } = await signedUp(app, AN);
    const res = await request(app)
      .get('/v1/places?excludeVisited=true&limit=1')
      .set('Authorization', `Bearer ${token}`);

    const page = expectPage(res);
    expect(page.items[0]?.me).toEqual({ wantToGo: false, visited: false });
  });

  it('marks session cookies Secure when behind an HTTPS reverse proxy', async () => {
    const { app } = makeTestApp();
    const setCookies = (res: request.Response): string[] => {
      const header = res.headers['set-cookie'];
      return Array.isArray(header) ? header : typeof header === 'string' ? [header] : [];
    };

    const httpSignUp = await request(app).post('/v1/auth/sign-up').send(AN);
    expectSession(httpSignUp, 201);
    const httpCookies = setCookies(httpSignUp);
    expect(httpCookies).toHaveLength(2);
    for (const cookie of httpCookies) {
      expect(cookie).not.toMatch(/;\s*Secure\b/i);
    }

    const httpsSignIn = await request(app)
      .post('/v1/auth/sign-in')
      .set('X-Forwarded-Proto', 'https')
      .send({ email: AN.email, password: AN.password });
    const session = expectSession(httpsSignIn, 200);
    const httpsCookies = setCookies(httpsSignIn);
    expect(httpsCookies).toHaveLength(2);
    expect(httpsCookies).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^atp_session=.*;.*HttpOnly.*;.*Secure\b/i),
        expect.stringMatching(/^atp_logged_in=1;.*Secure\b/i),
      ]),
    );

    const httpsSignOut = await request(app)
      .post('/v1/auth/sign-out')
      .set('X-Forwarded-Proto', 'https')
      .set('Authorization', `Bearer ${session.token}`);
    expect(httpsSignOut.status).toBe(204);
    const clearedCookies = setCookies(httpsSignOut);
    expect(clearedCookies).toHaveLength(2);
    expect(clearedCookies).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^atp_session=;.*HttpOnly.*;.*Secure\b/i),
        expect.stringMatching(/^atp_logged_in=;.*Secure\b/i),
      ]),
    );
  });
});
