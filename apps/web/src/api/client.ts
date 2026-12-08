import { ApiProblemError, ApiTransportError, isProblemDetails } from './problem.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequestOptions<T = unknown> {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  parse?: (data: unknown) => T;
}

type UnauthenticatedHandler = () => void;

let onUnauthenticated: UnauthenticatedHandler | null = null;
let authToken: string | null = null;

/** Registers a global callback invoked whenever the API responds with `unauthenticated`. */
export function setUnauthenticatedHandler(handler: UnauthenticatedHandler | null): void {
  onUnauthenticated = handler;
}

/**
 * Stores the session token strictly in memory (never in `localStorage` or `sessionStorage`).
 * Cleared on sign-out or when the API responds with `unauthenticated`.
 */
export function setAuthToken(token: string | null): void {
  authToken = token;
}

function assertApiPath(path: string): void {
  if (path !== '/v1' && !path.startsWith('/v1/') && !path.startsWith('/v1?')) {
    throw new Error(`API paths must stay under /v1 (received: ${path}).`);
  }
}

function parseJsonSafe(raw: string): unknown {
  if (raw.trim() === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Single HTTP client for `/v1/*`.
 * Always sends `credentials: 'same-origin'` so httpOnly session cookies work
 * without exposing tokens to page scripts.
 */
export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions<T> = {},
): Promise<T> {
  assertApiPath(path);

  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (authToken !== null && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const init: RequestInit = {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers,
  };

  if (options.signal !== undefined) {
    init.signal = options.signal;
  }

  if (options.body !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    init.body = JSON.stringify(options.body);
  }

  const response = await fetch(path, init);
  const rawBody = await response.text();
  const parsedBody = parseJsonSafe(rawBody);

  if (!response.ok) {
    if (isProblemDetails(parsedBody)) {
      const problemError = new ApiProblemError(parsedBody);
      if (problemError.kind === 'unauthenticated') {
        authToken = null;
        onUnauthenticated?.();
      }
      throw problemError;
    }
    throw new ApiTransportError(
      response.status,
      `Request failed with status ${response.status} and non-problem body.`,
    );
  }

  if (parsedBody === undefined && rawBody.trim() !== '') {
    throw new ApiTransportError(response.status, 'Response body is not JSON.');
  }

  // When `parse` is provided, empty bodies (such as 204) must still pass through `parse`.
  return options.parse !== undefined ? options.parse(parsedBody) : (parsedBody as T);
}

/** Sends a request whose success body is ignored or empty (such as HTTP 204). */
export async function apiRequestVoid(
  path: string,
  options: Omit<ApiRequestOptions<never>, 'parse'> = {},
): Promise<void> {
  await apiRequest(path, options);
}
