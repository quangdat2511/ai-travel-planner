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

const SESSION_HINT_COOKIE = 'atp_logged_in';

function hasSessionHintCookie(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie
    .split(';')
    .some((entry) => entry.trim().startsWith(`${SESSION_HINT_COOKIE}=`));
}

function clearSessionHintCookie(): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${SESSION_HINT_COOKIE}=; Max-Age=0; path=/`;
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
      clearSessionHintCookie();
      return null;
    }
    throw error;
  }
}

/**
 * Current session resolver for the web shell.
 *
 * When the browser holds the non-secret `atp_logged_in` hint cookie set on sign-in/sign-up,
 * restores the session from `GET /v1/me` using the `httpOnly` `atp_session` cookie.
 * Without the hint cookie, resolves to `null` immediately without an unauthenticated `/v1/me` call.
 */
export function fetchCurrentSession(signal?: AbortSignal): Promise<AuthSession | null> {
  if (!hasSessionHintCookie()) {
    return Promise.resolve(null);
  }
  return loadAccountFromMe(signal);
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

export function updateMyDisplayName(displayName: string): Promise<AuthSession> {
  return apiRequest<AuthSession>('/v1/me/display-name', {
    method: 'PUT',
    body: { displayName },
    parse: parseAccount,
  });
}

export async function logoutSession(): Promise<void> {
  await apiRequestVoid('/v1/auth/sign-out', { method: 'POST' });
}

export function requestPasswordReset(email: string): Promise<void> {
  return apiRequestVoid('/v1/auth/forgot-password', { method: 'POST', body: { email } });
}

export function resetAccountPassword(token: string, newPassword: string): Promise<void> {
  return apiRequestVoid('/v1/auth/reset-password', {
    method: 'POST',
    body: { token, newPassword },
  });
}

export function changeAccountPassword(currentPassword: string, newPassword: string): Promise<void> {
  return apiRequestVoid('/v1/auth/change-password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
}
