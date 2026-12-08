import { apiRequest, apiRequestVoid } from './client.js';
import { ApiProblemError } from './problem.js';

export type UserRole = 'traveler' | 'business' | 'admin';

/** Account payload returned by `GET /v1/me` (docs/contract/auth.md). */
export interface AuthSession {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  interests: string[];
  createdAt: string;
}

function isUserRole(value: unknown): value is UserRole {
  return value === 'traveler' || value === 'business' || value === 'admin';
}

export function parseAccount(value: unknown): AuthSession {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Invalid account payload.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' ||
    typeof record.email !== 'string' ||
    typeof record.displayName !== 'string' ||
    !isUserRole(record.role) ||
    !Array.isArray(record.interests) ||
    !record.interests.every((item) => typeof item === 'string') ||
    typeof record.createdAt !== 'string'
  ) {
    throw new Error('Invalid account payload.');
  }
  return {
    id: record.id,
    email: record.email,
    displayName: record.displayName,
    role: record.role,
    interests: record.interests,
    createdAt: record.createdAt,
  };
}

/**
 * Loads the current session from `GET /v1/me` using same-origin credentials.
 * Returns null when the backend reports `unauthenticated`.
 */
export async function loadAccountFromMe(signal?: AbortSignal): Promise<AuthSession | null> {
  try {
    return await apiRequest<AuthSession>('/v1/me', {
      ...(signal === undefined ? {} : { signal }),
      parse: parseAccount,
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.kind === 'unauthenticated') {
      return null;
    }
    throw error;
  }
}

/**
 * Current session resolver for the web shell.
 *
 * `docs/contract/auth.md` (#10) currently authenticates via `Authorization: Bearer <token>` and does
 * not issue an `httpOnly` cookie yet. Because browser scripts must never store or read tokens, the
 * shell stays anonymous on initial load until a contract+backend commit adds `httpOnly` cookie
 * transport for `GET /v1/me` and `POST /v1/auth/sign-out`.
 */
export function fetchCurrentSession(_signal?: AbortSignal): Promise<AuthSession | null> {
  return Promise.resolve(null);
}

export interface SessionPayload {
  token: string;
  expiresAt: string;
  account: AuthSession;
}

export const INTEREST_OPTIONS = [
  { value: 'history', label: 'Lịch sử' },
  { value: 'culture', label: 'Văn hóa' },
  { value: 'art', label: 'Nghệ thuật' },
  { value: 'architecture', label: 'Kiến trúc' },
  { value: 'religion', label: 'Tâm linh & Tín ngưỡng' },
  { value: 'nature', label: 'Thiên nhiên' },
  { value: 'photography', label: 'Chụp ảnh' },
  { value: 'food', label: 'Ẩm thực' },
  { value: 'street_food', label: 'Ăn vặt đường phố' },
  { value: 'cafe', label: 'Cà phê' },
  { value: 'nightlife', label: 'Về đêm' },
  { value: 'shopping', label: 'Mua sắm' },
  { value: 'entertainment', label: 'Giải trí' },
  { value: 'local_life', label: 'Đời sống địa phương' },
  { value: 'family', label: 'Gia đình' },
  { value: 'music', label: 'Âm nhạc' },
  { value: 'view', label: 'Ngắm cảnh' },
] as const;

function parseSessionPayload(value: unknown): SessionPayload {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Invalid session payload.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.token !== 'string' || typeof record.expiresAt !== 'string') {
    throw new Error('Invalid session payload.');
  }
  return {
    token: record.token,
    expiresAt: record.expiresAt,
    account: parseAccount(record.account),
  };
}

export async function signUpAccount(input: {
  email: string;
  password: string;
  displayName: string;
}): Promise<SessionPayload> {
  return apiRequest<SessionPayload>('/v1/auth/sign-up', {
    method: 'POST',
    body: input,
    parse: parseSessionPayload,
  });
}

export async function signInAccount(input: {
  email: string;
  password: string;
}): Promise<SessionPayload> {
  return apiRequest<SessionPayload>('/v1/auth/sign-in', {
    method: 'POST',
    body: input,
    parse: parseSessionPayload,
  });
}

export async function updateMyInterests(interests: string[]): Promise<AuthSession> {
  return apiRequest<AuthSession>('/v1/me/interests', {
    method: 'PUT',
    body: { interests },
    parse: parseAccount,
  });
}

export async function logoutSession(): Promise<void> {
  await apiRequestVoid('/v1/auth/sign-out', { method: 'POST' });
}
