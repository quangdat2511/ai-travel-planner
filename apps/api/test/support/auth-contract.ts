// The shapes of docs/contract/auth.md, written from the contract and not imported from src/,
// so that a change in the code cannot change the test.
import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';
import { INTERESTS } from './contract.js';

// Section 1: an instant in a response is city time, +07:00, without a fraction of a second.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/;

export const accountSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  email: z.string().min(3),
  displayName: z.string().min(1),
  role: z.enum(['traveler', 'business', 'admin']),
  interests: z.array(z.enum(INTERESTS)),
  createdAt: z.string().regex(INSTANT),
});

export const sessionSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.string().regex(INSTANT),
  account: accountSchema,
});

export type AccountBody = z.infer<typeof accountSchema>;
export type SessionBody = z.infer<typeof sessionSchema>;

function expectJson(res: Response, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.headers['content-type']).toMatch(/^application\/json/);
  expect(res.headers['cache-control']).toBe('no-store');
}

/** Checks a Session response (section 3) and returns the parsed body. */
export function expectSession(res: Response, status: 200 | 201): SessionBody {
  expectJson(res, status);
  const parsed = sessionSchema.safeParse(res.body);
  expect(parsed.error?.issues ?? [], 'session shape').toEqual([]);
  if (!parsed.success) throw parsed.error;
  expect(new Set(parsed.data.account.interests).size).toBe(parsed.data.account.interests.length);
  return parsed.data;
}

/** Checks an Account response (section 3) and returns the parsed body. */
export function expectAccount(res: Response): AccountBody {
  expectJson(res, 200);
  const parsed = accountSchema.safeParse(res.body);
  expect(parsed.error?.issues ?? [], 'account shape').toEqual([]);
  if (!parsed.success) throw parsed.error;
  return parsed.data;
}

/** The field names of a validation problem, in code point order. */
export function errorFields(res: Response): string[] {
  const body = res.body as { errors?: { parameter: string }[] };
  return (body.errors ?? []).map((error) => error.parameter).sort();
}

export interface Credentials {
  email: string;
  password: string;
  displayName: string;
}

// Passphrases with spaces: the secret scanner of CI does not take them for real keys.
export const AN: Credentials = {
  email: 'an@example.com',
  password: 'correct horse battery',
  displayName: 'An',
};

export const BINH: Credentials = {
  email: 'binh@example.com',
  password: 'another long pass phrase',
  displayName: 'Bình',
};

export function signUp(app: Express, body: unknown): request.Test {
  return request(app)
    .post('/v1/auth/sign-up')
    .send(body as object);
}

export function signIn(app: Express, body: unknown): request.Test {
  return request(app)
    .post('/v1/auth/sign-in')
    .send(body as object);
}

export function signOut(app: Express, token?: string): request.Test {
  const req = request(app).post('/v1/auth/sign-out');
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}

export function getMe(app: Express, token?: string): request.Test {
  const req = request(app).get('/v1/me');
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}

export function putInterests(app: Express, token: string | undefined, body: unknown): request.Test {
  const req = request(app)
    .put('/v1/me/interests')
    .send(body as object);
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}

/** Signs up and returns the session. */
export async function signedUp(app: Express, credentials: Credentials): Promise<SessionBody> {
  return expectSession(await signUp(app, credentials), 201);
}
