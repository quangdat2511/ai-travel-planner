import { apiRequest, apiRequestVoid } from './client';
import { ApiProblemError } from './problem';

export type UserRole = 'traveler' | 'business' | 'admin';

export interface AuthSession {
  userId: string;
  role: UserRole;
}

function isUserRole(value: unknown): value is UserRole {
  return value === 'traveler' || value === 'business' || value === 'admin';
}

function parseAuthSession(value: unknown): AuthSession {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Invalid session payload.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.userId !== 'string' || !isUserRole(record.role)) {
    throw new Error('Invalid session payload.');
  }
  return { userId: record.userId, role: record.role };
}

/**
 * Reads the current signed-in session using the backend httpOnly cookie.
 * Returns null when the caller is anonymous or the auth endpoint is not mounted yet.
 */
export async function fetchCurrentSession(signal?: AbortSignal): Promise<AuthSession | null> {
  try {
    return await apiRequest<AuthSession>('/v1/auth/me', {
      ...(signal === undefined ? {} : { signal }),
      parse: parseAuthSession,
    });
  } catch (error) {
    if (error instanceof ApiProblemError) {
      if (error.kind === 'unauthenticated' || error.kind === 'notFound') {
        return null;
      }
    }
    throw error;
  }
}

export async function logoutSession(): Promise<void> {
  await apiRequestVoid('/v1/auth/logout', { method: 'POST' });
}
