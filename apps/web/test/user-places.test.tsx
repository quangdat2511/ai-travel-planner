import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAuthToken } from '../src/api/client.js';
import { PROBLEM_TYPES } from '../src/api/problem.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { MyPlacesPage } from '../src/pages/MyPlacesPage.js';
import { PlaceDetailPage } from '../src/pages/PlaceDetailPage.js';

function jsonResponse(body: unknown, status: number, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

const ACCOUNT = {
  id: 'u-an',
  email: 'an@example.com',
  displayName: 'An',
  role: 'traveler' as const,
  interests: ['history'],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const SAMPLE_PLACE = {
  id: 'p001',
  name: 'Bảo tàng Chứng tích Chiến tranh',
  nameEn: 'War Remnants Museum',
  type: 'museum',
  typeName: 'Bảo tàng',
  district: 'quan-3',
  districtName: 'Quận 3',
  address: '28 Võ Văn Tần, Quận 3, TP.HCM',
  location: { lat: 10.7795, lng: 106.6921, precision: 'poi' as const },
  description: 'Bảo tàng lịch sử nổi tiếng tại Quận 3.',
  setting: 'indoor' as const,
  priceLevel: 1,
  ticketPriceVnd: 40_000,
  typicalDurationMin: 90,
  openingHours: null,
  openingHoursNote: null,
  interests: ['history'],
  status: 'checked' as const,
  photo: null,
  sources: [{ url: 'https://baotangchungtichchientranh.vn', covers: ['hours'] }],
  checkedOn: '2026-11-24',
  menu: [],
  me: { wantToGo: false, visited: false },
};

describe('Issue #85 web user places and reviews', () => {
  afterEach(() => {
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders visited places map and want-to-go list on MyPlacesPage, and checks in from want-to-go', async () => {
    setAuthToken('tok-an');
    const wantItem = {
      place: {
        ...SAMPLE_PLACE,
        id: 'p002',
        name: 'Chợ Bến Thành',
        me: { wantToGo: true, visited: false },
      },
      addedAt: '2026-12-22T14:00:00+07:00',
    };
    const visitedItem = {
      place: { ...SAMPLE_PLACE, me: { wantToGo: false, visited: true } },
      visitedAt: '2026-12-22T15:00:00+07:00',
    };

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url.endsWith('/v1/me') && method === 'GET') {
        return Promise.resolve(jsonResponse(ACCOUNT, 200));
      }
      if (url.endsWith('/v1/me/places') && method === 'GET') {
        return Promise.resolve(jsonResponse({ wantToGo: [wantItem], visited: [visitedItem] }, 200));
      }
      if (url.endsWith('/v1/me/check-ins/p002') && method === 'PUT') {
        return Promise.resolve(
          jsonResponse(
            {
              placeId: 'p002',
              wantToGo: true,
              visited: true,
              visitedAt: '2026-12-22T16:00:00+07:00',
            },
            200,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ error: 'unexpected' }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(ACCOUNT)}>
        <MyPlacesPage onGoToAuth={vi.fn()} onOpenPlace={vi.fn()} onExplore={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Bản đồ các nơi đã đến (1)' }),
      ).toBeInTheDocument();
    });

    // Map pin for visited place is rendered.
    expect(
      screen.getByRole('button', { name: 'Ghim 1: Bảo tàng Chứng tích Chiến tranh (Quận 3)' }),
    ).toBeInTheDocument();

    // Want-to-go item is rendered with Check-in button.
    expect(screen.getByRole('heading', { name: 'Chợ Bến Thành' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check-in ngay' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/v1/me/check-ins/p002'),
        expect.objectContaining({ method: 'PUT' }),
      );
    });
  });

  it('shows check-in refusal when reviewing without check-in, then accepts review after check-in', async () => {
    setAuthToken('tok-an');
    let visited = false;
    const reviews: {
      id: string;
      placeId: string;
      authorId: string;
      authorDisplayName: string;
      rating: number;
      comment: string | null;
      createdAt: string;
      updatedAt: string;
    }[] = [];

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url.endsWith('/v1/me') && method === 'GET') {
        return Promise.resolve(jsonResponse(ACCOUNT, 200));
      }
      if (url.endsWith('/v1/places/p001') && method === 'GET') {
        const avg =
          reviews.length === 0 ? null : reviews.reduce((s, r) => s + r.rating, 0) / reviews.length;
        return Promise.resolve(
          jsonResponse(
            {
              ...SAMPLE_PLACE,
              me: { wantToGo: false, visited },
              reviews: { items: reviews, averageRating: avg, reviewCount: reviews.length },
            },
            200,
          ),
        );
      }
      if (url.endsWith('/v1/places/p001/reviews') && method === 'GET') {
        const avg =
          reviews.length === 0 ? null : reviews.reduce((s, r) => s + r.rating, 0) / reviews.length;
        return Promise.resolve(
          jsonResponse({ items: reviews, averageRating: avg, reviewCount: reviews.length }, 200),
        );
      }
      if (url.endsWith('/v1/places/p001/reviews') && method === 'POST') {
        if (!visited) {
          return Promise.resolve(
            jsonResponse(
              {
                type: PROBLEM_TYPES.checkInRequired,
                title: 'Check-in required',
                status: 403,
                detail: 'Check in at this place before reviewing it.',
              },
              403,
              'application/problem+json',
            ),
          );
        }
        const created = {
          id: 'rev-1',
          placeId: 'p001',
          authorId: 'u-an',
          authorDisplayName: 'An',
          rating: 5,
          comment: 'Rất đáng đi!',
          createdAt: '2026-12-22T15:00:00+07:00',
          updatedAt: '2026-12-22T15:00:00+07:00',
        };
        reviews.push(created);
        return Promise.resolve(jsonResponse(created, 201));
      }
      if (url.endsWith('/v1/me/check-ins/p001') && method === 'PUT') {
        visited = true;
        return Promise.resolve(
          jsonResponse(
            {
              placeId: 'p001',
              wantToGo: false,
              visited: true,
              visitedAt: '2026-12-22T15:00:00+07:00',
            },
            200,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ error: 'unexpected' }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(ACCOUNT)}>
        <PlaceDetailPage placeId="p001" onBack={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Check-in đã đến' })).toBeInTheDocument();
    });

    // Try submitting review before check-in -> server refuses with 403 check-in-required.
    fireEvent.click(screen.getByRole('button', { name: 'Gửi đánh giá' }));

    await waitFor(() => {
      expect(screen.getByText('Cần check-in trước khi đánh giá')).toBeInTheDocument();
    });

    // Now check in.
    fireEvent.click(screen.getByRole('button', { name: 'Check-in đã đến' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '✓ Đã check-in tại đây' })).toBeInTheDocument();
    });

    // Submit review again -> accepted and displayed.
    fireEvent.change(screen.getByLabelText('Nhận xét (không bắt buộc)'), {
      target: { value: 'Rất đáng đi!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi đánh giá' }));

    await waitFor(() => {
      expect(screen.getByText('Rất đáng đi!')).toBeInTheDocument();
    });
    expect(screen.getByText('Điểm trung bình: 5 / 5 (1 đánh giá)')).toBeInTheDocument();
  });

  it('says that it loads the places before the first answer, not that the list is empty', async () => {
    const resolvers: ((response: Response) => void)[] = [];
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(ACCOUNT)}>
        <MyPlacesPage onGoToAuth={vi.fn()} onOpenPlace={vi.fn()} onExplore={vi.fn()} />
      </AuthProvider>,
    );

    expect(await screen.findByText('Đang tải danh sách địa điểm...')).toBeInTheDocument();
    expect(screen.queryByText('Bạn chưa check-in địa điểm nào.')).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    resolvers[0]?.(jsonResponse({ wantToGo: [], visited: [] }, 200));

    expect(await screen.findByText('Bạn chưa check-in địa điểm nào.')).toBeInTheDocument();
    expect(screen.queryByText('Đang tải danh sách địa điểm...')).toBeNull();
  });
});
