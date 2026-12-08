import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAuthToken } from '../src/api/client.js';
import {
  buildPlanPrompt,
  confirmPlaces,
  createTrip,
  editPlan,
  listPlans,
  listTrips,
  savePlan,
  startPlan,
} from '../src/api/plans.js';

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('plans API client', () => {
  afterEach(() => {
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('builds a concise prompt within 1000 characters from request form fields', () => {
    const prompt = buildPlanPrompt({
      startTime: '08:30',
      endTime: '20:30',
      startPoint: 'Quận 1',
      budgetMode: 'personal',
      budgetAmountVnd: 500_000,
      notes: 'Thích bảo tàng và cà phê',
    });

    expect(prompt).toContain('08:30–20:30');
    expect(prompt).toContain('Quận 1');
    expect(prompt).toContain('Ngân sách cá nhân');
    expect(prompt).toContain('500.000');
    expect(prompt).toContain('Thích bảo tàng và cà phê');
    expect(prompt?.length).toBeLessThanOrEqual(1000);
  });

  it('calls trip and plan endpoints with expected paths, methods, and Idempotency-Key', async () => {
    setAuthToken('tok-plan-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ items: [] }, 200))
      .mockResolvedValueOnce(jsonResponse({ id: 't-1' }, 201))
      .mockResolvedValueOnce(jsonResponse({ items: [] }, 200))
      .mockResolvedValueOnce(jsonResponse({ id: 'p-1', status: 'proposed' }, 201))
      .mockResolvedValueOnce(jsonResponse({ id: 'p-1', status: 'draft' }, 200))
      .mockResolvedValueOnce(jsonResponse({ id: 'p-1', status: 'draft' }, 200))
      .mockResolvedValueOnce(jsonResponse({ id: 'p-1', status: 'saved' }, 200));
    vi.stubGlobal('fetch', fetchMock);

    await listTrips('g-1');
    await createTrip('g-1', {
      title: 'Saigon Weekend',
      startDate: '2026-12-12',
      endDate: '2026-12-13',
    });
    await listPlans('t-1');
    await startPlan('t-1', { prompt: 'Street food' }, 'idem-key-123');
    await confirmPlaces('p-1', { pinnedPlaceIds: ['pl-1'], removedPlaceIds: ['pl-2'] });
    const schedule = {
      days: [
        {
          date: '2026-12-12',
          stops: [{ placeId: 'pl-1', arrive: '09:00', leave: '10:30', items: [] }],
        },
      ],
    };
    await editPlan('p-1', schedule);
    await savePlan('p-1', schedule);

    expect(fetchMock).toHaveBeenCalledTimes(7);

    const [startUrl, startInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(startUrl).toBe('/v1/trips/t-1/plans');
    expect(startInit.method).toBe('POST');
    expect(new Headers(startInit.headers).get('Idempotency-Key')).toBe('idem-key-123');

    const [confirmUrl, confirmInit] = fetchMock.mock.calls[4] as [string, RequestInit];
    expect(confirmUrl).toBe('/v1/plans/p-1/confirm-places');
    expect(confirmInit.method).toBe('POST');

    const [saveUrl, saveInit] = fetchMock.mock.calls[6] as [string, RequestInit];
    expect(saveUrl).toBe('/v1/plans/p-1/save');
    expect(saveInit.method).toBe('POST');
  });
});
