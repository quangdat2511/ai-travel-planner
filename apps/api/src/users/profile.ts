import type { AccountRepository } from '../auth/accounts.js';
import type { Interest } from '../places/catalog.js';
import { compareCodePoints } from '../places/text.js';
import type { UserPlaceRepository } from './user-places.js';

// The profile is the only data about a member that the agent may send to a model: the interests
// and the visited places. It never holds the name, the email or the id (CLAUDE.md, Never).
// The get_profile tool (#12) returns it, for the user id of the session.

export interface TravelerProfile {
  interests: readonly Interest[];
  visitedPlaceIds: readonly string[];
}

export async function travelerProfile(
  userId: string,
  deps: { accounts: AccountRepository; userPlaces: UserPlaceRepository },
): Promise<TravelerProfile | null> {
  const account = await deps.accounts.findById(userId);
  if (account === null) return null;
  const visited = await deps.userPlaces.visitedPlaceIds(userId);
  return {
    interests: [...account.interests],
    visitedPlaceIds: [...visited].sort(compareCodePoints),
  };
}
