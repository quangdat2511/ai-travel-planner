// docs/contract/put-spending-cap.md: a member sets only their own cap (rule P1).
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../support/app.js';
import { errorFields } from '../support/auth-contract.js';
import { expectProblem } from '../support/contract.js';
import { expectGroup, expectMember, getGroup, putCap, world } from '../support/groups-contract.js';

describe('2 and 4: a member sets their own cap', () => {
  it('sets the cap of the caller, and the group shows it', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    const res = await putCap(app, binh.token, group.id, binh.account.id, {
      spendingCapVnd: 1_500_000,
    });

    expect(expectMember(res)).toEqual({
      userId: binh.account.id,
      displayName: 'Bình',
      spendingCapVnd: 1_500_000,
      isOwner: false,
    });
    const seen = expectGroup(await getGroup(app, an.token, group.id));
    expect(seen.members.find((member) => member.userId === binh.account.id)?.spendingCapVnd).toBe(
      1_500_000,
    );
  });

  it('gives the same answer to the same request twice', async () => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    const body = { spendingCapVnd: 1_500_000 };
    const first = expectMember(await putCap(app, binh.token, group.id, binh.account.id, body));
    const second = expectMember(await putCap(app, binh.token, group.id, binh.account.id, body));
    expect(second).toEqual(first);
  });

  it('lets the owner set their own cap, and removes a cap with null', async () => {
    const { app } = makeTestApp();
    const { an, group } = await world(app);

    const set = await putCap(app, an.token, group.id, an.account.id, { spendingCapVnd: 2_000_000 });
    expect(expectMember(set)).toMatchObject({ spendingCapVnd: 2_000_000, isOwner: true });
    const removed = await putCap(app, an.token, group.id, an.account.id, { spendingCapVnd: null });
    expect(expectMember(removed).spendingCapVnd).toBeNull();
  });

  it.each([0, 1_000_000_000])('accepts a cap of %s', async (spendingCapVnd) => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    const res = await putCap(app, binh.token, group.id, binh.account.id, { spendingCapVnd });
    expect(expectMember(res).spendingCapVnd).toBe(spendingCapVnd);
  });
});

describe('3.3: nobody sets the cap of another member', () => {
  it('refuses the owner who changes the cap of a member, with 403', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    await putCap(app, binh.token, group.id, binh.account.id, { spendingCapVnd: 1_500_000 });

    const res = await putCap(app, an.token, group.id, binh.account.id, { spendingCapVnd: 100 });
    expectProblem(res, 'forbidden');
    const seen = expectGroup(await getGroup(app, binh.token, group.id));
    expect(seen.members.find((member) => member.userId === binh.account.id)?.spendingCapVnd).toBe(
      1_500_000,
    );
  });

  it('refuses a member who changes the cap of the owner, with 403', async () => {
    const { app } = makeTestApp();
    const { an, binh, group } = await world(app);
    const res = await putCap(app, binh.token, group.id, an.account.id, { spendingCapVnd: 0 });

    expectProblem(res, 'forbidden');
    const seen = expectGroup(await getGroup(app, an.token, group.id));
    expect(seen.members[0]?.spendingCapVnd).toBeNull();
  });

  it('refuses the id of nobody with 403', async () => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    expectProblem(
      await putCap(app, binh.token, group.id, 'u-nobody', { spendingCapVnd: 1 }),
      'forbidden',
    );
  });
});

describe('3.2: a caller outside the group', () => {
  it('gets 404 group-not-found, with the same body as for a missing group', async () => {
    const { app } = makeTestApp();
    const { an, chi, group } = await world(app);

    const ownId = await putCap(app, chi.token, group.id, chi.account.id, { spendingCapVnd: 1 });
    const anId = await putCap(app, chi.token, group.id, an.account.id, { spendingCapVnd: 1 });
    const missing = await putCap(app, chi.token, 'g-none', chi.account.id, { spendingCapVnd: 1 });

    expectProblem(ownId, 'group-not-found');
    expectProblem(anId, 'group-not-found');
    expectProblem(missing, 'group-not-found');
    expect(ownId.body).toEqual(missing.body);
    expect(anId.body).toEqual(missing.body);
  });
});

describe('3: the order of checks', () => {
  it('answers 401 first, without a valid session', async () => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    expectProblem(
      await putCap(app, undefined, group.id, binh.account.id, { spendingCapVnd: 1 }),
      'unauthenticated',
    );
    expectProblem(
      await putCap(app, 'not-a-token', 'g-none', binh.account.id, { spendingCapVnd: -1 }),
      'unauthenticated',
    );
  });

  it('checks the group, then the user id, then the body', async () => {
    const { app } = makeTestApp();
    const { an, binh, chi, group } = await world(app);
    const bad = { spendingCapVnd: -1 };

    expectProblem(await putCap(app, chi.token, group.id, chi.account.id, bad), 'group-not-found');
    expectProblem(await putCap(app, binh.token, group.id, an.account.id, bad), 'forbidden');
    expectProblem(await putCap(app, binh.token, group.id, binh.account.id, bad), 'validation');
  });
});

describe('2: the body', () => {
  it.each([
    ['an empty body', {}, ['spendingCapVnd']],
    ['a cap below 0', { spendingCapVnd: -1 }, ['spendingCapVnd']],
    ['a cap with a fraction', { spendingCapVnd: 1.5 }, ['spendingCapVnd']],
    ['a cap as a string', { spendingCapVnd: '1500000' }, ['spendingCapVnd']],
    ['a cap above 1000000000', { spendingCapVnd: 1_000_000_001 }, ['spendingCapVnd']],
    ['a boolean', { spendingCapVnd: true }, ['spendingCapVnd']],
    ['a user id in the body', { spendingCapVnd: 1, userId: 'u-other' }, ['userId']],
  ])('refuses %s', async (_name, body, fields) => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    const res = await putCap(app, binh.token, group.id, binh.account.id, body);

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(fields);
  });

  it('refuses a body that is not a JSON object', async () => {
    const { app } = makeTestApp();
    const { binh, group } = await world(app);
    const res = await request(app)
      .put(`/v1/groups/${group.id}/members/${binh.account.id}/spending-cap`)
      .set('Authorization', `Bearer ${binh.token}`)
      .set('Content-Type', 'application/json')
      .send('{"spendingCapVnd": ');

    expectProblem(res, 'validation');
    expect(errorFields(res)).toEqual(['body']);
  });
});

describe('5: other methods', () => {
  it.each(['get', 'post', 'delete', 'patch'] as const)(
    '%s gets 405 with Allow: PUT',
    async (method) => {
      const { app } = makeTestApp();
      const res = await request(app)[method]('/v1/groups/g-1/members/u-1/spending-cap');

      expectProblem(res, 'method-not-allowed');
      expect(res.headers.allow).toBe('PUT');
    },
  );
});
