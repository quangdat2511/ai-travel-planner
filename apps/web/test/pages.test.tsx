import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { setAuthToken } from '../src/api/client.js';
import { PROBLEM_TYPES, type ProblemDetails } from '../src/api/problem.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { AuthAndProfilePage } from '../src/pages/AuthAndProfilePage.js';
import { GroupsPage } from '../src/pages/GroupsPage.js';
import { JoinInvitePage } from '../src/pages/JoinInvitePage.js';
import { PlaceDetailPage } from '../src/pages/PlaceDetailPage.js';
import { SearchPage } from '../src/pages/SearchPage.js';

function jsonResponse(body: unknown, status: number, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': contentType },
  });
}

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
  openingHours: {
    mon: [{ open: '07:30', close: '17:30' }],
    tue: [{ open: '07:30', close: '17:30' }],
    wed: [{ open: '07:30', close: '17:30' }],
    thu: [{ open: '07:30', close: '17:30' }],
    fri: [{ open: '07:30', close: '17:30' }],
    sat: [
      { open: '07:30', close: '12:00' },
      { open: '13:00', close: '17:30' },
    ],
    sun: [],
  },
  openingHoursNote: 'Ngừng bán vé trước 17:00.',
  interests: ['history'],
  status: 'checked' as const,
  photo: null,
  sources: [{ url: 'https://baotangchungtichchientranh.vn', covers: ['hours', 'prices'] }],
  checkedOn: '2026-11-24',
};

describe('Issue #15 web pages', () => {
  afterEach(() => {
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('signs in, stores token only in memory, and saves profile interests', async () => {
    const account = {
      id: 'u-an',
      email: 'an@example.com',
      displayName: 'An',
      role: 'traveler' as const,
      interests: [] as string[],
      createdAt: '2026-12-05T14:00:00+07:00',
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          { token: 'secret-tok-123', expiresAt: '2026-12-12T14:00:00+07:00', account },
          200,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ ...account, interests: ['history'] }, 200));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthAndProfilePage />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Email')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'an@example.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Hồ sơ cá nhân/ })).toBeInTheDocument();
    });

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    fireEvent.click(screen.getByLabelText('Lịch sử'));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sở thích' }));

    await waitFor(() => {
      expect(screen.getByText('Đã lưu sở thích thành công.')).toBeInTheDocument();
    });

    const [, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const headers = new Headers(putInit.headers);
    expect(headers.get('Authorization')).toBe('Bearer secret-tok-123');
  });

  it('renders problem details by `type` on sign-in failure', async () => {
    const problem: ProblemDetails = {
      type: PROBLEM_TYPES.invalidCredentials,
      title: 'Ignored misleading title',
      status: 401,
      detail: 'Ignored misleading detail',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(problem, 401, 'application/problem+json')),
    );

    render(
      <AuthProvider>
        <AuthAndProfilePage />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Email')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'an@example.com' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveAttribute('data-problem-kind', 'invalidCredentials');
      expect(alert).toHaveTextContent('Sai email hoặc mật khẩu');
    });
  });

  it('filters places by type, district, openAt date/time, priceLevel and paginates with nextCursor', async () => {
    const secondPlace = { ...SAMPLE_PLACE, id: 'p002', name: 'Cà phê Sáng' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ items: [SAMPLE_PLACE], nextCursor: 'cur-1' }, 200))
      .mockResolvedValueOnce(jsonResponse({ items: [SAMPLE_PLACE], nextCursor: 'cur-2' }, 200))
      .mockResolvedValueOnce(jsonResponse({ items: [secondPlace], nextCursor: null }, 200));
    vi.stubGlobal('fetch', fetchMock);

    const onSelectPlace = vi.fn();
    render(<SearchPage onSelectPlace={onSelectPlace} />);

    await waitFor(() => {
      expect(screen.getByText('Bảo tàng Chứng tích Chiến tranh')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Loại địa điểm'), { target: { value: 'museum' } });
    fireEvent.change(screen.getByLabelText('Quận / Thành phố'), { target: { value: 'quan-3' } });
    fireEvent.change(screen.getByLabelText('Mức giá'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Giờ mở cửa'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Ngày'), { target: { value: '2026-12-12' } });
    fireEvent.change(screen.getByLabelText('Giờ (UTC+7)'), { target: { value: '12:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm kiếm' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    const [filteredUrl] = fetchMock.mock.calls[1] as [string];
    expect(filteredUrl).toContain('type=museum');
    expect(filteredUrl).toContain('district=quan-3');
    expect(filteredUrl).toContain('priceLevel=1');
    expect(filteredUrl).toContain('openAt=2026-12-12T12%3A30%3A00%2B07%3A00');

    fireEvent.click(screen.getByRole('button', { name: 'Xem trang sau' }));

    await waitFor(() => {
      expect(screen.getByText('Cà phê Sáng')).toBeInTheDocument();
    });
    const [cursorUrl] = fetchMock.mock.calls[2] as [string];
    expect(cursorUrl).toContain('cursor=cur-2');
  });

  it('restores search filters and loaded results after viewing a place', async () => {
    const secondPlace = { ...SAMPLE_PLACE, id: 'p002', name: 'Bảo tàng Thành phố' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ items: [SAMPLE_PLACE], nextCursor: null }, 200))
      .mockResolvedValueOnce(jsonResponse({ items: [SAMPLE_PLACE], nextCursor: 'cur-2' }, 200))
      .mockResolvedValueOnce(jsonResponse({ items: [secondPlace], nextCursor: null }, 200))
      .mockResolvedValueOnce(jsonResponse({ ...SAMPLE_PLACE, menu: [] }, 200));
    vi.stubGlobal('fetch', fetchMock);
    const initialPath = window.location.pathname;
    window.history.replaceState(null, '', '/search');
    try {
      render(<App />);
      await screen.findByRole('heading', { name: SAMPLE_PLACE.name });
      fireEvent.change(screen.getByLabelText('Loại địa điểm'), { target: { value: 'museum' } });
      fireEvent.click(screen.getByRole('button', { name: 'Tìm kiếm' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Xem trang sau' }));
      await screen.findByRole('heading', { name: secondPlace.name });

      const [detailsLink] = screen.getAllByRole('link', { name: 'Xem chi tiết & menu' });
      if (detailsLink === undefined) throw new Error('Missing place detail link');
      fireEvent.click(detailsLink);
      await screen.findByRole('heading', { name: SAMPLE_PLACE.name, level: 1 });
      expect(screen.queryByRole('button', { name: 'Tìm kiếm' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Quay lại tìm kiếm/ }));

      expect(await screen.findByRole('heading', { name: secondPlace.name })).toBeVisible();
      expect(screen.getByLabelText('Loại địa điểm')).toHaveValue('museum');
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      window.history.replaceState(null, '', initialPath);
    }
  });

  it('shows place detail with OpenStreetMap, opening hours, menu prices, and sources', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            ...SAMPLE_PLACE,
            menu: [
              { itemId: 'm1', name: 'Vé vào cổng', kind: 'ticket', priceVnd: 40_000 },
              { itemId: 'm2', name: 'Nước suối', kind: 'drink', priceVnd: 15_000 },
            ],
          },
          200,
        ),
      ),
    );

    render(<PlaceDetailPage placeId="p001" onBack={vi.fn()} />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Bảo tàng Chứng tích Chiến tranh' }),
      ).toBeInTheDocument();
    });

    expect(screen.getByTitle('Bản đồ Bảo tàng Chứng tích Chiến tranh')).toHaveAttribute(
      'src',
      expect.stringContaining('openstreetmap.org/export/embed.html'),
    );
    expect(screen.getByText('07:30 – 12:00, 13:00 – 17:30')).toBeInTheDocument();
    expect(screen.getByText('Đóng cửa')).toBeInTheDocument();
    expect(screen.getAllByText('Vé vào cổng').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Nước suối')).toBeInTheDocument();
    expect(screen.getByText(/15\.000/)).toBeInTheDocument();
    expect(screen.getByText('https://baotangchungtichchientranh.vn')).toBeInTheDocument();
  });

  it.each([
    { illustration: false, alt: 'Bảo tàng Chứng tích Chiến tranh' },
    { illustration: true, alt: 'Ảnh minh họa: Bảo tàng' },
  ])('credits the photo, and labels an illustration ($illustration)', async (sample) => {
    const photo = {
      url: 'https://thumb.wikimedia.org/a.jpg',
      credit: 'Prenn, CC BY-SA 3.0',
      pageUrl: 'https://commons.wikimedia.org/wiki/File:A.jpg',
      illustration: sample.illustration,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ ...SAMPLE_PLACE, photo, menu: [] }, 200)),
    );
    render(<PlaceDetailPage placeId="p001" onBack={vi.fn()} />);

    expect(await screen.findByRole('img', { name: sample.alt })).toHaveAttribute('src', photo.url);
    expect(screen.getByRole('link', { name: photo.credit })).toHaveAttribute('href', photo.pageUrl);
    expect(screen.queryAllByText(/không phải địa điểm này/)).toHaveLength(
      sample.illustration ? 1 : 0,
    );
  });

  it('manages groups, creates invite link, and only renders cap editor for current user', async () => {
    const account = {
      id: 'u-an',
      email: 'an@example.com',
      displayName: 'An',
      role: 'traveler' as const,
      interests: [],
      createdAt: '2026-12-05T14:00:00+07:00',
    };
    const group = {
      id: 'g-1',
      name: 'Cuối tuần',
      budgetVnd: 6_000_000,
      ownerId: 'u-an',
      members: [
        { userId: 'u-an', displayName: 'An', spendingCapVnd: null, isOwner: true },
        { userId: 'u-linh', displayName: 'Linh', spendingCapVnd: 1_500_000, isOwner: false },
      ],
      createdAt: '2026-12-05T14:00:00+07:00',
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ items: [group] }, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          { token: 'inv-tok-1', groupId: 'g-1', expiresAt: '2026-12-12T14:00:00+07:00' },
          201,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { userId: 'u-an', displayName: 'An', spendingCapVnd: 2_000_000, isOwner: true },
          200,
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(account)}>
        <GroupsPage onGoToAuth={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Cuối tuần' })).toBeInTheDocument();
    });

    // Only one spending cap input exists (for current user An, not for Linh).
    expect(screen.getAllByLabelText('Mức trần của bạn (VND)')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Tạo link mời' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Link mời tham gia nhóm')).toHaveValue(
        `${window.location.origin}/join/inv-tok-1`,
      );
    });

    fireEvent.change(screen.getByLabelText('Mức trần của bạn (VND)'), {
      target: { value: '2000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mức trần' }));

    await waitFor(() => {
      expect(screen.getByText('Đã cập nhật mức trần.')).toBeInTheDocument();
    });
  });

  it('shows invite-not-found error clearly when accepting an expired invite', async () => {
    const account = {
      id: 'u-an',
      email: 'an@example.com',
      displayName: 'An',
      role: 'traveler' as const,
      interests: [],
      createdAt: '2026-12-05T14:00:00+07:00',
    };
    const problem: ProblemDetails = {
      type: PROBLEM_TYPES.inviteNotFound,
      title: 'Invite not found',
      status: 404,
      detail: 'No invite has this token.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(problem, 404, 'application/problem+json')),
    );

    render(
      <AuthProvider loadSession={() => Promise.resolve(account)}>
        <JoinInvitePage token="expired-tok" onJoined={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Tham gia nhóm' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tham gia nhóm' }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveAttribute('data-problem-kind', 'inviteNotFound');
      expect(alert).toHaveTextContent('Lời mời không hợp lệ');
    });
  });
});
