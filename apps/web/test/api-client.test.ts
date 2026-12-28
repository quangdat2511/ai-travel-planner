import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, apiRequestVoid, setUnauthenticatedHandler } from '../src/api/client.js';
import {
  ApiProblemError,
  ApiTransportError,
  describeApiError,
  PROBLEM_TYPE_BASE,
  PROBLEM_TYPES,
  type ProblemDetails,
} from '../src/api/problem.js';

function jsonResponse(body: unknown, status: number, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

describe('apiRequest', () => {
  afterEach(() => {
    setUnauthenticatedHandler(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('always sends credentials: same-origin and returns parsed JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: [], nextCursor: null }, 200));
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiRequest<{ items: unknown[]; nextCursor: string | null }>('/v1/places');

    expect(data).toEqual({ items: [], nextCursor: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/v1/places');
    expect(init.credentials).toBe('same-origin');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('rejects paths outside /v1 before touching the network', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('https://evil.example/steal')).rejects.toThrow(/\/v1/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('classifies RFC 9457 problem details by `type` rather than `title` or `detail`', async () => {
    const onUnauth = vi.fn();
    setUnauthenticatedHandler(onUnauth);

    // Intentionally misleading title and detail to prove classification ignores them.
    const problem: ProblemDetails = {
      type: PROBLEM_TYPES.unauthenticated,
      title: 'Invalid request',
      status: 401,
      detail: 'Validation failed on field foo',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(problem, 401, 'application/problem+json')),
    );

    let caught: unknown;
    try {
      await apiRequest('/v1/places?excludeVisited=true');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiProblemError);
    const apiError = caught as ApiProblemError;
    expect(apiError.kind).toBe('unauthenticated');
    expect(apiError.status).toBe(401);
    expect(onUnauth).toHaveBeenCalledTimes(1);
  });

  it('exposes field errors for validation problems', async () => {
    const problem: ProblemDetails = {
      type: PROBLEM_TYPES.validation,
      title: 'Invalid request',
      status: 400,
      detail: '2 query parameters are invalid.',
      errors: [
        { parameter: 'limit', detail: 'must be an integer from 1 to 50' },
        { parameter: 'district', detail: 'is not a supported district' },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(problem, 400, 'application/problem+json')),
    );

    let caught: unknown;
    try {
      await apiRequest('/v1/places?limit=51');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiProblemError);
    const apiError = caught as ApiProblemError;
    expect(apiError.kind).toBe('validation');
    expect(apiError.getFieldErrors()).toEqual({
      limit: ['must be an integer from 1 to 50'],
      district: ['is not a supported district'],
    });
  });

  it('throws ApiTransportError when an error response is not problem details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        }),
      ),
    );

    await expect(apiRequest('/v1/places')).rejects.toBeInstanceOf(ApiTransportError);
  });

  it('throws ApiTransportError when a 2xx response body is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html><body>Not API JSON</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      ),
    );

    await expect(apiRequest('/v1/me')).rejects.toBeInstanceOf(ApiTransportError);
  });

  it('runs `parse` even when a 2xx response has an empty body such as 204', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    const parse = vi.fn(() => {
      throw new Error('Expected JSON body');
    });

    await expect(apiRequest('/v1/me', { parse })).rejects.toThrow('Expected JSON body');
    expect(parse).toHaveBeenCalledWith(undefined);
  });

  it('resolves cleanly for 204 No Content responses without a parser', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    await expect(apiRequestVoid('/v1/auth/sign-out', { method: 'POST' })).resolves.toBeUndefined();
  });

  it('classifies and describes 429 rate-limited problems', async () => {
    const problem: ProblemDetails = {
      type: `${PROBLEM_TYPE_BASE}rate-limited`,
      title: 'Too many requests',
      status: 429,
      detail: 'Daily limit of 20 new plans reached.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(problem, 429, 'application/problem+json')),
    );

    let caught: unknown;
    try {
      await apiRequest('/v1/trips/t-1/plans', { method: 'POST', body: {} });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiProblemError);
    const apiError = caught as ApiProblemError;
    expect(apiError.kind).toBe('rateLimited');
    expect(apiError.status).toBe(429);

    const described = describeApiError(apiError);
    expect(described.kind).toBe('rateLimited');
    expect(described.title).not.toBe('Lỗi từ máy chủ');
    expect(described.title).toContain('giới hạn');
  });

  it('classifies and describes 503 model-unavailable problems', async () => {
    const problem: ProblemDetails = {
      type: `${PROBLEM_TYPE_BASE}model-unavailable`,
      title: 'Model unavailable',
      status: 503,
      detail: 'Model provider returned HTTP 503.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(problem, 503, 'application/problem+json')),
    );

    let caught: unknown;
    try {
      await apiRequest('/v1/trips/t-1/plans', { method: 'POST', body: {} });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiProblemError);
    const apiError = caught as ApiProblemError;
    expect(apiError.kind).toBe('modelUnavailable');
    expect(apiError.status).toBe(503);

    const described = describeApiError(apiError);
    expect(described.kind).toBe('modelUnavailable');
    expect(described.title).not.toBe('Lỗi từ máy chủ');
    expect(described.title).toContain('AI');
  });
});
