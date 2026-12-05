// The shapes of docs/contract/groups.md and docs/contract/put-spending-cap.md, written from the
// contracts and not imported from src/, so that a change in the code cannot change the test.
import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';
import { AN, BINH, type Credentials, type SessionBody, signedUp } from './auth-contract.js';

const ID = z.string().regex(/^[a-z0-9-]{1,64}$/);
const INSTANT = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/);
const MONEY = z.number().int().min(0).max(1_000_000_000);

export const memberSchema = z.strictObject({
  userId: ID,
  displayName: z.string().min(1),
  spendingCapVnd: MONEY.nullable(),
  isOwner: z.boolean(),
});

export const groupSchema = z.strictObject({
  id: ID,
  name: z.string().min(1).max(60),
  budgetVnd: MONEY.nullable(),
  ownerId: ID,
  members: z.array(memberSchema).min(1),
  createdAt: INSTANT,
});

export const inviteSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  groupId: ID,
  expiresAt: INSTANT,
});

export type MemberBody = z.infer<typeof memberSchema>;
export type GroupBody = z.infer<typeof groupSchema>;
export type InviteBody = z.infer<typeof inviteSchema>;

function parse<T>(res: Response, status: number, schema: z.ZodType<T>, name: string): T {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.headers['content-type']).toMatch(/^application\/json/);
  expect(res.headers['cache-control']).toBe('no-store');
  const parsed = schema.safeParse(res.body);
  expect(parsed.error?.issues ?? [], `${name} shape`).toEqual([]);
  if (!parsed.success) throw parsed.error;
  return parsed.data;
}

/** Checks a Group (groups.md, section 3): one owner, listed first, who is `ownerId`. */
export function expectGroup(res: Response, status: 200 | 201 = 200): GroupBody {
  const group = parse(res, status, groupSchema, 'group');
  expect(group.members.filter((member) => member.isOwner)).toHaveLength(1);
  expect(group.members[0]?.userId).toBe(group.ownerId);
  expect(group.members[0]?.isOwner).toBe(true);
  expect(new Set(group.members.map((member) => member.userId)).size).toBe(group.members.length);
  // A member never has an email address in a response.
  expect(JSON.stringify(res.body)).not.toContain('@');
  return group;
}

export function expectMember(res: Response): MemberBody {
  return parse(res, 200, memberSchema, 'member');
}

export function expectInvite(res: Response): InviteBody {
  return parse(res, 201, inviteSchema, 'invite');
}

export function expectGroupList(res: Response): GroupBody[] {
  return parse(res, 200, z.strictObject({ items: z.array(groupSchema) }), 'group list').items;
}

function withToken(req: request.Test, token: string | undefined): request.Test {
  return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
}

export function createGroup(app: Express, token: string | undefined, body: unknown): request.Test {
  return withToken(request(app).post('/v1/groups'), token).send(body as object);
}

export function listGroups(app: Express, token: string | undefined): request.Test {
  return withToken(request(app).get('/v1/groups'), token);
}

export function getGroup(app: Express, token: string | undefined, groupId: string): request.Test {
  return withToken(request(app).get(`/v1/groups/${groupId}`), token);
}

export function patchGroup(
  app: Express,
  token: string | undefined,
  groupId: string,
  body: unknown,
): request.Test {
  return withToken(request(app).patch(`/v1/groups/${groupId}`), token).send(body as object);
}

export function makeInvite(app: Express, token: string | undefined, groupId: string): request.Test {
  return withToken(request(app).post(`/v1/groups/${groupId}/invites`), token);
}

export function acceptInvite(
  app: Express,
  token: string | undefined,
  inviteToken: string,
): request.Test {
  return withToken(request(app).post(`/v1/invites/${inviteToken}/accept`), token);
}

export function putCap(
  app: Express,
  token: string | undefined,
  groupId: string,
  userId: string,
  body: unknown,
): request.Test {
  return withToken(
    request(app).put(`/v1/groups/${groupId}/members/${userId}/spending-cap`),
    token,
  ).send(body as object);
}

export const CHI: Credentials = {
  email: 'chi@example.com',
  password: 'a third long pass phrase',
  displayName: 'Chi',
};

export interface World {
  an: SessionBody;
  binh: SessionBody;
  chi: SessionBody;
  /** An's group: An is the owner, Bình joined by an invite, Chi is outside. */
  group: GroupBody;
}

export async function world(app: Express): Promise<World> {
  const an = await signedUp(app, AN);
  const binh = await signedUp(app, BINH);
  const chi = await signedUp(app, CHI);
  const created = expectGroup(
    await createGroup(app, an.token, { name: 'Weekend in Saigon', budgetVnd: 6_000_000 }),
    201,
  );
  const invite = expectInvite(await makeInvite(app, an.token, created.id));
  const group = expectGroup(await acceptInvite(app, binh.token, invite.token));
  return { an, binh, chi, group };
}
