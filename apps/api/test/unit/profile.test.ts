import { describe, expect, it } from 'vitest';
import { InMemoryAccountRepository } from '../../src/auth/accounts.js';
import { InMemoryUserPlaceRepository } from '../../src/users/user-places.js';
import { travelerProfile } from '../../src/users/profile.js';

// The profile is what the agent may send to a model: interests and visited places, never a name or
// an email (CLAUDE.md, Never).

async function world(): Promise<{
  accounts: InMemoryAccountRepository;
  userPlaces: InMemoryUserPlaceRepository;
}> {
  const accounts = new InMemoryAccountRepository();
  await accounts.create({
    id: 'u-1',
    email: 'an.nguyen@example.com',
    displayName: 'Nguyễn Văn An',
    passwordHash: 'hash',
    role: 'traveler',
    createdAt: new Date('2026-12-05T07:00:00Z'),
  });
  await accounts.setInterests('u-1', ['street_food', 'history']);
  const userPlaces = new InMemoryUserPlaceRepository();
  userPlaces.checkIn('u-1', 'p099');
  userPlaces.checkIn('u-1', 'p002');
  userPlaces.addWantToGo('u-1', 'p050');
  return { accounts, userPlaces };
}

describe('travelerProfile', () => {
  it('gives the interests and the visited places only', async () => {
    const profile = await travelerProfile('u-1', await world());
    expect(profile).toEqual({
      interests: ['street_food', 'history'],
      visitedPlaceIds: ['p002', 'p099'],
    });
  });

  it('never holds the name or the email of the account', async () => {
    const text = JSON.stringify(await travelerProfile('u-1', await world()));
    expect(text).not.toContain('an.nguyen@example.com');
    expect(text).not.toContain('Nguyễn Văn An');
    expect(text).not.toContain('u-1');
  });

  it('returns null for a user without an account', async () => {
    expect(await travelerProfile('u-none', await world())).toBeNull();
  });
});
