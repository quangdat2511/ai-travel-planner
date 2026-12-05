// docs/contract/groups.md: groups, the group total and invite links.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../support/app.js';
import {
  AN,
  BINH,
  errorFields,
  expectSession,
  signedUp,
  signIn,
} from '../support/auth-contract.js';
import { expectPage, expectProblem } from '../support/contract.js';
import {
  acceptInvite,
  CHI,
  createGroup,
  expectGroup,
  expectGroupList,
  expectInvite,
  getGroup,
  listGroups,
  makeInvite,
  patchGroup,
  world,
} from '../support/groups-contract.js';

const DAY_MS = 24 * 3_600_000;

describe('4.1 POST /v1/groups', () => {
  it('makes a group whose owner and only member is the caller', async () => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);
    const group = expectGroup(
      await createGroup(app, an.token, { name: '  Weekend in Saigon ', budgetVnd: 6_000_000 }),
      201,
    );

    expect(group).toEqual({
      id: group.id,
      name: 'Weekend in Saigon',
      budgetVnd: 6_000_000,
      ownerId: an.account.id,
      members: [{ userId: an.account.id, displayName: 'An', spendingCapVnd: null, isOwner: true }],
      createdAt: '2026-11-28T14:00:00+07:00',
    });
  });

  it('makes a group without a total when budgetVnd is missing', async () => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);
    const group = expectGroup(await createGroup(app, an.token, { name: 'Weekend' }), 201);
    expect(group.budgetVnd).toBeNull();
  });

  it.each([0, 1_000_000_000, null])('accepts a total of %s', async (budgetVnd) => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);
    const group = expectGroup(
      await createGroup(app, an.token, { name: 'Weekend', budgetVnd }),
      201,
    );
    expect(group.budgetVnd).toBe(budgetVnd);
  });

  it.each([
    ['an empty body', {}, ['name']],
    ['a name of spaces only', { name: '   ' }, ['name']],
    ['a name of 61 characters', { name: 'n'.repeat(61) }, ['name']],
    ['a total below 0', { name: 'Weekend', budgetVnd: -1 }, ['budgetVnd']],
    ['a total with a fraction', { name: 'Weekend', budgetVnd: 1.5 }, ['budgetVnd']],
    ['a total as a string', { name: 'Weekend', budgetVnd: '6000000' }, ['budgetVnd']],
    ['a total above 1000000000', { name: 'Weekend', budgetVnd: 1_000_000_001 }, ['budgetVnd']],
    ['an owner id', { name: 'Weekend', ownerId: 'u-linh' }, ['ownerId']],
  ])('refuses %s', async (_name, body, fields) => {
    const { app } = makeTestApp();
    const an = await signedUp(app, AN);
    const res = await createGroup(app, an.token, body);

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(fields);
    expect(expectGroupList(await listGroups(app, an.token))).toEqual([]);
  });

  it('needs a valid session', async () => {
    const { app } = makeTestApp();
    expectProblem(await createGroup(app, undefined, { name: 'Weekend' }), 'unauthenticated');
    expectProblem(await createGroup(app, 'not-a-token', { name: 'Weekend' }), 'unauthenticated');
  });
});

describe('4.2 GET /v1/groups', () => {
  it('lists the groups of the caller only, the oldest first', async () => {
    const { app, clock } = makeTestApp();
    const an = await signedUp(app, AN);
    const binh = await signedUp(app, BINH);
    const chi = await signedUp(app, CHI);

    const first = expectGroup(await createGroup(app, an.token, { name: 'First' }), 201);
    clock.advance(60_000);
    const second = expectGroup(await createGroup(app, an.token, { name: 'Second' }), 201);
    const other = expectGroup(await createGroup(app, binh.token, { name: 'Other' }), 201);

    const ids = (groups: { id: string }[]) => groups.map((group) => group.id);
    expect(ids(expectGroupList(await listGroups(app, an.token)))).toEqual([first.id, second.id]);
    expect(ids(expectGroupList(await listGroups(app, binh.token)))).toEqual([other.id]);
    expect(expectGroupList(await listGroups(app, chi.token))).toEqual([]);
  });

  it('needs a valid session', async () => {
    const { app } = makeTestApp();
    expectProblem(await listGroups(app, undefined), 'unauthenticated');
  });
});

describe('4.3 GET /v1/groups/{groupId}', () => {
  it('returns the group and its members, in the order in which they joined', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);

    const seen = expectGroup(await getGroup(app, binh.token, group.id));
    expect(seen).toEqual(group);
    expect(seen.members).toEqual([
      { userId: an.account.id, displayName: 'An', spendingCapVnd: null, isOwner: true },
      { userId: binh.account.id, displayName: 'Bình', spendingCapVnd: null, isOwner: false },
    ]);
  });

  it('answers a caller outside the group as if the group did not exist', async () => {
    const { app } = makeTestApp();
    const { chi, group } = await world(app);

    const outside = await getGroup(app, chi.token, group.id);
    const missing = await getGroup(app, chi.token, 'g-none');
    expectProblem(outside, 'group-not-found');
    expectProblem(missing, 'group-not-found');
    expect(outside.body).toEqual(missing.body);
  });

  it('needs a valid session', async () => {
    const { app } = makeTestApp();
    const { group } = await world(app);
    expectProblem(await getGroup(app, undefined, group.id), 'unauthenticated');
  });
});

describe('4.4 PATCH /v1/groups/{groupId}', () => {
  it('lets the owner change the name and the total, and keeps a missing field', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);

    const renamed = expectGroup(
      await patchGroup(app, an.token, group.id, { name: 'Long weekend' }),
    );
    expect(renamed.name).toBe('Long weekend');
    expect(renamed.budgetVnd).toBe(6_000_000);

    const cheaper = expectGroup(
      await patchGroup(app, an.token, group.id, { budgetVnd: 5_500_000 }),
    );
    expect(cheaper).toEqual({ ...renamed, budgetVnd: 5_500_000 });

    const cleared = expectGroup(await patchGroup(app, an.token, group.id, { budgetVnd: null }));
    expect(cleared.budgetVnd).toBeNull();
    expect(cleared.name).toBe('Long weekend');
  });

  it('refuses a member who is not the owner with 403', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);

    expectProblem(await patchGroup(app, binh.token, group.id, { budgetVnd: 1 }), 'forbidden');
    expectProblem(await patchGroup(app, binh.token, group.id, { budgetVnd: -1 }), 'forbidden');
    expect(expectGroup(await getGroup(app, an.token, group.id)).budgetVnd).toBe(6_000_000);
  });

  it('answers a caller outside the group with 404, before it reads the body', async () => {
    const { app } = makeTestApp();
    const { chi, group } = await world(app);
    expectProblem(await patchGroup(app, chi.token, group.id, { budgetVnd: 1 }), 'group-not-found');
    expectProblem(await patchGroup(app, chi.token, group.id, {}), 'group-not-found');
  });

  it.each([
    ['an empty body', {}, ['body']],
    ['a name of 61 characters', { name: 'n'.repeat(61) }, ['name']],
    ['a total below 0', { budgetVnd: -1 }, ['budgetVnd']],
    ['an owner id', { ownerId: 'u-other' }, ['ownerId']],
  ])('refuses %s from the owner', async (_name, body, fields) => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const res = await patchGroup(app, an.token, group.id, body);

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(fields);
  });
});

describe('4.5 and 4.6 invite links', () => {
  it('lets a member make an invite that lasts 7 days', async () => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    const invite = expectInvite(await makeInvite(app, binh.token, group.id));

    expect(invite.groupId).toBe(group.id);
    expect(invite.expiresAt).toBe('2026-12-05T14:00:00+07:00');
  });

  it('answers a caller outside the group with 404', async () => {
    const { app } = makeTestApp();
    const { chi, group } = await world(app);
    expectProblem(await makeInvite(app, chi.token, group.id), 'group-not-found');
    expectProblem(await makeInvite(app, undefined, group.id), 'unauthenticated');
  });

  it('lets another account join once, and a second accept changes nothing', async () => {
    const { app } = makeTestApp();
    const { an, chi, group } = await world(app);
    const invite = expectInvite(await makeInvite(app, an.token, group.id));

    const joined = expectGroup(await acceptInvite(app, chi.token, invite.token));
    expect(joined.members.map((member) => member.displayName)).toEqual(['An', 'Bình', 'Chi']);
    expect(expectGroup(await acceptInvite(app, chi.token, invite.token))).toEqual(joined);
    expect(expectGroup(await getGroup(app, chi.token, group.id))).toEqual(joined);
    expect(expectGroupList(await listGroups(app, chi.token)).map((item) => item.id)).toEqual([
      group.id,
    ]);
  });

  it('refuses an unknown token, and a token from the instant of expiresAt', async () => {
    const { app, clock } = makeTestApp();
    const { an, chi, group } = await world(app);
    const invite = expectInvite(await makeInvite(app, an.token, group.id));

    expectProblem(await acceptInvite(app, chi.token, 'x'.repeat(43)), 'invite-not-found');
    clock.advance(7 * DAY_MS - 1);
    const stillOpen = await signedUp(app, {
      email: 'dung@example.com',
      password: 'a fourth long pass phrase',
      displayName: 'Dũng',
    });
    expectGroup(await acceptInvite(app, stillOpen.token, invite.token));
    // A session also lasts 7 days, and the contract checks the session first (401 before 404).
    // Chi signs in again, so that only the invite is at the end of its life.
    const chiAgain = expectSession(
      await signIn(app, { email: CHI.email, password: CHI.password }),
      200,
    );
    clock.advance(1);
    expectProblem(await acceptInvite(app, chiAgain.token, invite.token), 'invite-not-found');
    expectProblem(await getGroup(app, chiAgain.token, group.id), 'group-not-found');
  });

  it('opens the group of the invite only', async () => {
    const { app } = makeTestApp();
    const { an, chi, group } = await world(app);
    const otherGroup = expectGroup(await createGroup(app, an.token, { name: 'Other' }), 201);
    const invite = expectInvite(await makeInvite(app, an.token, group.id));

    expectGroup(await acceptInvite(app, chi.token, invite.token));
    expectProblem(await getGroup(app, chi.token, otherGroup.id), 'group-not-found');
  });

  it('needs a valid session to accept', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const invite = expectInvite(await makeInvite(app, an.token, group.id));
    expectProblem(await acceptInvite(app, undefined, invite.token), 'unauthenticated');
  });
});

describe('4.7 other methods', () => {
  it.each([
    ['delete', '/v1/groups', 'GET, HEAD, POST'],
    ['put', '/v1/groups/g-1', 'GET, HEAD, PATCH'],
    ['delete', '/v1/groups/g-1', 'GET, HEAD, PATCH'],
    ['get', '/v1/groups/g-1/invites', 'POST'],
    ['get', '/v1/invites/abc/accept', 'POST'],
  ] as const)('%s %s gets 405 with Allow: %s', async (method, path, allow) => {
    const { app } = makeTestApp();
    const res = await request(app)[method](path);

    expectProblem(res, 'method-not-allowed');
    expect(res.headers.allow).toBe(allow);
  });
});

describe('a group made through the API on GET /v1/places', () => {
  it('counts the members that joined by an invite', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);
    const res = await request(app)
      .get(`/v1/places?groupId=${group.id}&limit=1`)
      .set('Authorization', `Bearer ${an.token}`);

    expect(expectPage(res).items[0]?.group?.memberCount).toBe(2);
  });
});
