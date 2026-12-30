import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AuthSession } from '../src/api/auth.js';
import { setAuthToken } from '../src/api/client.js';
import type { Group } from '../src/api/groups.js';
import type { PlaceDetail } from '../src/api/places.js';
import type { Plan, Trip } from '../src/api/plans.js';
import { PROBLEM_TYPES, type ProblemDetails } from '../src/api/problem.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { PlansPage } from '../src/pages/PlansPage.js';

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ACCOUNT_AN: AuthSession = {
  id: 'u-an',
  email: 'an@example.com',
  displayName: 'An',
  role: 'traveler',
  interests: ['history'],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const GROUP_SAIGON: Group = {
  id: 'g-1',
  name: 'Nhóm Sài Gòn',
  budgetVnd: 500_000,
  ownerId: 'u-an',
  members: [
    { userId: 'u-an', displayName: 'An', spendingCapVnd: 250_000, isOwner: true },
    { userId: 'u-binh', displayName: 'Bình', spendingCapVnd: 300_000, isOwner: false },
  ],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const TRIP_1: Trip = {
  id: 't-1',
  groupId: 'g-1',
  title: 'Cuối tuần Sài Gòn',
  startDate: '2026-12-12',
  endDate: '2026-12-13',
  createdBy: 'u-an',
  createdAt: '2026-12-08T10:00:00+07:00',
};

function makePlaceDetail(id: string, name: string): PlaceDetail {
  return {
    id,
    name,
    nameEn: name,
    type: 'museum',
    typeName: 'Bảo tàng',
    district: 'quan-1',
    districtName: 'Quận 1',
    address: '123 Lê Lợi, Quận 1',
    location: { lat: 10.77, lng: 106.69, precision: 'poi' },
    description: 'Địa điểm tham quan',
    setting: 'indoor',
    priceLevel: 1,
    ticketPriceVnd: 40_000,
    typicalDurationMin: 90,
    openingHours: null,
    openingHoursNote: null,
    interests: ['history'],
    status: 'checked',
    photo: null,
    sources: [],
    checkedOn: '2026-11-24',
    menu: [
      { itemId: `${id}-ticket`, name: `Vé ${name}`, kind: 'ticket', priceVnd: 40_000 },
      { itemId: `${id}-drink`, name: 'Cà phê sữa', kind: 'drink', priceVnd: 35_000 },
    ],
  };
}

const PROPOSED_PLACES = Array.from({ length: 8 }, (_, idx) => ({
  placeId: `pl-${String(idx + 1)}`,
  reason: `Phù hợp lịch trình #${String(idx + 1)}`,
  score: 9 - idx * 0.5,
}));

const PLAN_PROPOSED: Plan = {
  id: 'p-1',
  tripId: 't-1',
  groupId: 'g-1',
  createdBy: 'u-an',
  status: 'proposed',
  mode: 'agent',
  revision: 1,
  updatedBy: 'u-an',
  prompt: 'Khung giờ: 08:30–21:00',
  proposedPlaces: PROPOSED_PLACES,
  dayFrame: 'Sáng bảo tàng, chiều cà phê',
  pinnedPlaceIds: [],
  removedPlaceIds: [],
  schedule: null,
  cost: null,
  warnings: ['Agent đã chạm giới hạn 12 tool call, trả về bản tốt nhất.'],
  createdAt: '2026-12-08T10:05:00+07:00',
  updatedAt: '2026-12-08T10:05:00+07:00',
  savedAt: null,
};

const PLAN_DRAFT: Plan = {
  ...PLAN_PROPOSED,
  status: 'draft',
  pinnedPlaceIds: ['pl-1'],
  removedPlaceIds: ['pl-2'],
  schedule: {
    days: [
      {
        date: '2026-12-12',
        stops: [
          {
            placeId: 'pl-1',
            arrive: '09:00',
            leave: '10:30',
            items: [{ memberId: 'u-an', itemId: 'pl-1-ticket' }],
          },
          {
            placeId: 'pl-3',
            arrive: '11:00',
            leave: '12:30',
            items: [],
          },
        ],
      },
    ],
  },
  cost: {
    perMember: [
      { memberId: 'u-an', totalVnd: 40_000 },
      { memberId: 'u-binh', totalVnd: 0 },
    ],
    totalVnd: 40_000,
    stops: [
      {
        dayIndex: 0,
        stopIndex: 0,
        date: '2026-12-12',
        placeId: 'pl-1',
        perMember: [
          { memberId: 'u-an', totalVnd: 40_000 },
          { memberId: 'u-binh', totalVnd: 0 },
        ],
        totalVnd: 40_000,
      },
      {
        dayIndex: 0,
        stopIndex: 1,
        date: '2026-12-12',
        placeId: 'pl-3',
        perMember: [
          { memberId: 'u-an', totalVnd: 0 },
          { memberId: 'u-binh', totalVnd: 0 },
        ],
        totalVnd: 0,
      },
    ],
  },
  warnings: ['Agent đã chạm giới hạn 2 vòng sửa.'],
  updatedAt: '2026-12-08T10:06:00+07:00',
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function renderPlansPage() {
  return render(
    <AuthProvider loadSession={() => Promise.resolve(ACCOUNT_AN)}>
      <PlansPage onGoToAuth={vi.fn()} onGoToGroups={vi.fn()} />
    </AuthProvider>,
  );
}

describe('Issue #16 PlansPage', () => {
  afterEach(() => {
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('requires authentication without making network calls when anonymous', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <PlansPage onGoToAuth={vi.fn()} onGoToGroups={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Bạn cần đăng nhập để tạo chuyến đi/)).toBeInTheDocument();
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('builds a manual plan: no agent, an empty draft, add a stop, then Save', async () => {
    const manualDraft: Plan = {
      ...PLAN_PROPOSED,
      id: 'p-m',
      status: 'draft',
      mode: 'manual',
      prompt: null,
      proposedPlaces: [],
      dayFrame: null,
      warnings: [],
    };
    const stop = { placeId: 'pl-1', arrive: '09:00', leave: '10:30', items: [] };
    const editedSchedule = {
      days: [
        { date: '2026-12-12', stops: [stop] },
        { date: '2026-12-13', stops: [] },
      ],
    };
    const bodies: { method: string; url: string; body: unknown }[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        bodies.push({
          method,
          url,
          body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as unknown,
        });
      }
      if (url === '/v1/groups' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      }
      if (url === '/v1/groups/g-1/trips' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url === '/v1/trips/t-1/plans' && method === 'POST') {
        return Promise.resolve(jsonResponse(manualDraft, 201));
      }
      if (url.startsWith('/v1/places?')) {
        return Promise.resolve(
          jsonResponse({ items: [makePlaceDetail('pl-1', 'Bảo tàng Mẫu')], nextCursor: null }, 200),
        );
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, 'Bảo tàng Mẫu'), 200));
      }
      if (url === '/v1/plans/p-m/save' && method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            {
              ...manualDraft,
              status: 'saved',
              schedule: editedSchedule,
              cost: { perMember: [], totalVnd: 0, stops: [] },
              savedAt: '2026-12-08T10:08:00+07:00',
            },
            200,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    await waitFor(() => {
      expect(screen.getByLabelText('Tự lập lịch trình (thủ công)')).toBeEnabled();
    });
    fireEvent.click(screen.getByLabelText('Tự lập lịch trình (thủ công)'));
    // The page disables this button until the plans of the trip are loaded.
    const createDraft = screen.getByRole('button', { name: 'Tạo bản nháp tự lập' });
    await waitFor(() => {
      expect(createDraft).toBeEnabled();
    });
    fireEvent.click(createDraft);

    await waitFor(() => {
      expect(screen.getByText(/Lịch trình tự lập/)).toBeInTheDocument();
    });
    expect(bodies[0]).toMatchObject({ method: 'POST', url: '/v1/trips/t-1/plans' });
    expect(bodies[0]?.body).toMatchObject({ mode: 'manual' });
    expect(screen.queryByRole('heading', { name: /Bước 2/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Ngày 2 · 2026-12-13/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Tìm địa điểm theo tên'), {
      target: { value: 'bảo tàng' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Địa điểm')).toHaveValue('pl-1');
    });
    fireEvent.change(screen.getByLabelText('Giờ đi của điểm dừng mới'), {
      target: { value: '10:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào lịch trình' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /#1 · Bảo tàng Mẫu/ })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByText('Đã Save · Công khai nhóm')).toBeInTheDocument();
    });
    const save = bodies.find((entry) => entry.url === '/v1/plans/p-m/save');
    expect(save?.body).toEqual({ schedule: editedSchedule });
    expect(bodies.some((entry) => entry.url.endsWith('/confirm-places'))).toBe(false);
  });

  it('edits a saved schedule together and warns when another member saved first', async () => {
    const saved: Plan = {
      ...PLAN_DRAFT,
      status: 'saved',
      revision: 5,
      warnings: [],
      savedAt: '2026-12-08T10:08:00+07:00',
    };
    const binhStop = { placeId: 'pl-3', arrive: '14:00', leave: '15:00', items: [] };
    const byBinh: Plan = {
      ...saved,
      revision: 6,
      updatedBy: 'u-binh',
      schedule: { days: [{ date: '2026-12-12', stops: [binhStop] }] },
      updatedAt: '2026-12-08T10:20:00+07:00',
    };
    const puts: unknown[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';
      if (url === '/v1/groups' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      }
      if (url === '/v1/groups/g-1/trips' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [saved] }, 200));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      if (url === '/v1/plans/p-1' && method === 'PUT') {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as {
          schedule: Plan['schedule'];
          revision: number;
        };
        puts.push(body);
        if (body.revision === 5) {
          const conflict: ProblemDetails & { currentPlan: Plan } = {
            type: PROBLEM_TYPES.editConflict,
            title: 'Edit conflict',
            status: 409,
            detail: 'The schedule changed after revision 5.',
            currentPlan: byBinh,
          };
          return Promise.resolve(jsonResponse(conflict, 409));
        }
        return Promise.resolve(
          jsonResponse({ ...byBinh, revision: 7, updatedBy: 'u-an', schedule: body.schedule }, 200),
        );
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sửa lịch trình cùng nhóm' })).toBeInTheDocument();
    });
    expect(screen.getByText(/Bản #5, sửa lần cuối bởi An/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Giờ đến/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa lịch trình cùng nhóm' }));
    // The label shows the place id until the details of the place are loaded.
    fireEvent.change(await screen.findByLabelText('Giờ đi Địa điểm pl-3 #2'), {
      target: { value: '13:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi cho nhóm' }));

    const banner = await screen.findByText(/Bình đã sửa lịch trình này trước bạn \(bản #6\)/);
    expect(banner).toBeInTheDocument();
    expect(screen.getByText(/Thay đổi của bạn chưa được lưu/)).toBeInTheDocument();
    expect(
      screen.getByText(/Ngày 1 \(2026-12-12\): Địa điểm pl-3 14:00–15:00/),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(banner.closest('[role="alert"]')).toHaveFocus();
    });
    expect(puts[0]).toMatchObject({ revision: 5 });
    const mine = (puts[0] as { schedule: Plan['schedule'] }).schedule;
    expect(mine?.days[0]?.stops[1]?.leave).toBe('13:00');
    expect(screen.getByRole('button', { name: 'Lưu thay đổi cho nhóm' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu lại thay đổi của tôi lên bản mới' }));
    await waitFor(() => {
      expect(screen.queryByText(/đã sửa lịch trình này trước bạn/)).not.toBeInTheDocument();
    });
    expect(puts[1]).toEqual({ schedule: mine, revision: 6 });
    expect(screen.getByText(/Bản #7, sửa lần cuối bởi An/)).toBeInTheDocument();
  });

  it('shows the other member’s schedule when the user keeps their version after a conflict', async () => {
    const saved: Plan = { ...PLAN_DRAFT, status: 'saved', revision: 5, warnings: [] };
    const byBinh: Plan = {
      ...saved,
      revision: 6,
      updatedBy: 'u-binh',
      schedule: {
        days: [
          {
            date: '2026-12-12',
            stops: [{ placeId: 'pl-3', arrive: '14:00', leave: '15:00', items: [] }],
          },
        ],
      },
      updatedAt: '2026-12-08T10:20:00+07:00',
    };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';
      if (url === '/v1/groups')
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      if (url === '/v1/groups/g-1/trips') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans')
        return Promise.resolve(jsonResponse({ items: [saved] }, 200));
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      if (url === '/v1/plans/p-1' && method === 'PUT') {
        return Promise.resolve(
          jsonResponse(
            {
              type: PROBLEM_TYPES.editConflict,
              title: 'Edit conflict',
              status: 409,
              detail: 'The schedule changed after revision 5.',
              currentPlan: byBinh,
            },
            409,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa lịch trình cùng nhóm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi cho nhóm' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xem bản mới của nhóm' }));

    await waitFor(() => {
      expect(screen.getByText(/Bản #6, sửa lần cuối bởi Bình/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/đã sửa lịch trình này trước bạn/)).not.toBeInTheDocument();
    expect(screen.getByText(/14:00/)).toBeInTheDocument();
    expect(screen.queryByText(/#2 · /)).not.toBeInTheDocument();
  });

  it('reports a problem on a stop of a saved plan and lists it under the schedule', async () => {
    const saved: Plan = { ...PLAN_DRAFT, status: 'saved', revision: 4, warnings: [] };
    const reports: unknown[] = [];
    const posts: unknown[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';
      if (url === '/v1/groups')
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      if (url === '/v1/groups/g-1/trips') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans')
        return Promise.resolve(jsonResponse({ items: [saved] }, 200));
      if (url === '/v1/plans/p-1/reports' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: reports }, 200));
      }
      if (url === '/v1/plans/p-1/reports' && method === 'POST') {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as {
          dayIndex: number;
          stopIndex: number;
          reason: string;
          note?: string;
        };
        posts.push(body);
        const made = {
          id: 'r-1',
          planId: 'p-1',
          tripId: 't-1',
          groupId: 'g-1',
          reporterId: 'u-an',
          date: '2026-12-12',
          placeId: 'pl-3',
          arrive: '11:00',
          leave: '12:30',
          note: body.note ?? null,
          runId: 'p-1.build.abcd1234',
          planRevision: 4,
          createdAt: '2026-12-08T10:30:00+07:00',
          ...body,
        };
        reports.push(made);
        return Promise.resolve(jsonResponse(made, 201));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    const buttons = await screen.findAllByRole('button', { name: 'Báo lỗi điểm dừng' });
    expect(buttons).toHaveLength(2);
    const second = buttons[1];
    if (second === undefined) throw new Error('The second stop has no report button.');
    fireEvent.click(second);
    fireEvent.change(screen.getByLabelText('Lý do'), { target: { value: 'wrong_price' } });
    fireEvent.change(screen.getByLabelText(/Ghi chú/), { target: { value: ' Giá đã tăng ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo lỗi' }));

    expect(await screen.findByText(/Đã gửi báo lỗi/)).toBeInTheDocument();
    expect(posts).toEqual([
      { dayIndex: 0, stopIndex: 1, reason: 'wrong_price', note: 'Giá đã tăng' },
    ]);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Báo lỗi của lịch trình (1)' })).toBeVisible();
    });
    expect(
      screen.getByText(/Địa điểm pl-3 \(2026-12-12 11:00–12:30\) · An: Giá đã tăng/),
    ).toBeVisible();
  });

  it('runs the full two-step confirmation flow from request form to Save', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';

      if (url === '/v1/groups' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      }
      if (url === '/v1/groups/g-1/trips' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url === '/v1/groups/g-1/trips' && method === 'POST') {
        return Promise.resolve(jsonResponse(TRIP_1, 201));
      }
      if (url === '/v1/trips/t-1/plans' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [PLAN_PROPOSED] }, 200));
      }
      if (url === '/v1/trips/t-1/plans' && method === 'POST') {
        return Promise.resolve(jsonResponse(PLAN_PROPOSED, 201));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      if (url === '/v1/plans/p-1/confirm-places' && method === 'POST') {
        return Promise.resolve(jsonResponse(PLAN_DRAFT, 200));
      }
      if (url === '/v1/plans/p-1' && method === 'PUT') {
        return Promise.resolve(
          jsonResponse(
            {
              ...PLAN_DRAFT,
              updatedAt: '2026-12-08T10:07:00+07:00',
              cost: {
                ...PLAN_DRAFT.cost,
                totalVnd: 75_000,
                perMember: [
                  { memberId: 'u-an', totalVnd: 75_000 },
                  { memberId: 'u-binh', totalVnd: 0 },
                ],
              },
            },
            200,
          ),
        );
      }
      if (url === '/v1/plans/p-1/save' && method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            {
              ...PLAN_DRAFT,
              status: 'saved',
              warnings: [],
              savedAt: '2026-12-08T10:08:00+07:00',
            },
            200,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();

    await waitFor(() => {
      expect(screen.getByLabelText('Tên chuyến đi')).toBeInTheDocument();
    });

    // Step 1: Fill request form (dates, times, start point, personal budget)
    fireEvent.change(screen.getByLabelText('Tên chuyến đi'), {
      target: { value: 'Cuối tuần Sài Gòn' },
    });
    fireEvent.change(screen.getByLabelText('Ngày bắt đầu'), {
      target: { value: '2026-12-12' },
    });
    fireEvent.change(screen.getByLabelText('Ngày kết thúc'), {
      target: { value: '2026-12-13' },
    });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu'), { target: { value: '08:30' } });
    fireEvent.change(screen.getByLabelText('Giờ kết thúc'), { target: { value: '20:30' } });
    fireEvent.change(screen.getByLabelText('Điểm xuất phát'), { target: { value: 'Quận 1' } });
    fireEvent.change(screen.getByLabelText('Loại ngân sách'), {
      target: { value: 'personal' },
    });
    fireEvent.change(screen.getByLabelText('Ngân sách dự kiến (VNĐ, tùy chọn)'), {
      target: { value: '250000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gợi ý 8–12 địa điểm' }));

    // Step 2: Proposed places (8-12), score 0-10, reason, red warning, NO schedule/Save yet
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Bước 2: Đề xuất địa điểm \(8\)/ }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByText(/Agent đã chạm giới hạn 12 tool call/)).toBeInTheDocument();
    expect(screen.getByText('Điểm: 9.0/10')).toBeInTheDocument();
    expect(screen.getByText('Phù hợp lịch trình #1')).toBeInTheDocument();

    // Pin first place, remove second place
    const pinButtons = screen.getAllByRole('button', { name: 'Ghim' });
    const removeButtons = screen.getAllByRole('button', { name: 'Bỏ' });
    const firstPin = pinButtons[0];
    const secondRemove = removeButtons[1];
    if (firstPin === undefined || secondRemove === undefined) {
      throw new Error('Expected pin and remove buttons');
    }
    fireEvent.click(firstPin);
    fireEvent.click(secondRemove);

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận địa điểm' }));

    // Step 3: Draft schedule, cost from compute_cost, edit time/items/remove stop, Save
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Bước 3: Lịch trình dự kiến & Chỉnh sửa/ }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Bản nháp riêng tư — thành viên khác chỉ thấy lịch trình sau khi bạn bấm/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Agent đã chạm giới hạn 2 vòng sửa/)).toBeInTheDocument();
    expect(screen.getByText(/Tổng cả nhóm:/)).toHaveTextContent('40.000 ₫');

    // Edit time on first stop
    const arriveInput = screen.getByLabelText(/Giờ đến .* #1/);
    fireEvent.change(arriveInput, { target: { value: '09:30' } });

    // Add a menu item on first stop
    const addButtons = screen.getAllByRole('button', { name: 'Thêm món' });
    const firstAdd = addButtons[0];
    if (firstAdd === undefined) throw new Error('Expected add item button');
    fireEvent.click(firstAdd);

    // Update draft
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật bản nháp' }));
    await waitFor(() => {
      expect(screen.getByText(/Tổng cả nhóm:/)).toHaveTextContent('75.000 ₫');
    });

    // Remove second stop
    const removeStopButtons = screen.getAllByRole('button', { name: 'Bỏ điểm' });
    const secondRemoveStop = removeStopButtons[1];
    if (secondRemoveStop === undefined) throw new Error('Expected remove stop button');
    fireEvent.click(secondRemoveStop);

    // Save (Confirmation 2)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Bước 3: Lịch trình đã lưu/ }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Đã Save · Công khai nhóm')).toBeInTheDocument();
  });

  it('displays validator rule name and related stop when Save returns 422 plan-invalid', async () => {
    const problem: ProblemDetails = {
      type: PROBLEM_TYPES.planInvalid,
      title: 'Plan breaks a rule',
      status: 422,
      detail: 'The schedule breaks 1 rule(s).',
      errors: [
        {
          parameter: 'days[0].stops[1].arrive',
          detail: 'V2: Stop at pl-3 is outside opening hours on Saturday.',
        },
      ],
    };

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';

      if (url === '/v1/groups' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      }
      if (url === '/v1/groups/g-1/trips' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans' && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [PLAN_DRAFT] }, 200));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Bảo tàng ${placeId}`), 200));
      }
      if (url === '/v1/plans/p-1/save' && method === 'POST') {
        return Promise.resolve(jsonResponse(problem, 422));
      }
      return Promise.resolve(jsonResponse({}, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByText(/Lịch trình chưa hợp lệ theo bộ kiểm tra/)).toBeInTheDocument();
    });
    expect(screen.getByText('V2')).toBeInTheDocument();
    expect(screen.getByText(/Ngày 1, Điểm dừng #2/)).toBeInTheDocument();
    expect(screen.getByText(/outside opening hours/)).toBeInTheDocument();
  });

  it('shows inline error and disables Save when arrive time equals leave time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === '/v1/groups')
          return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
        if (url === '/v1/groups/g-1/trips')
          return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
        if (url === '/v1/trips/t-1/plans')
          return Promise.resolve(jsonResponse({ items: [PLAN_DRAFT] }, 200));
        if (url.startsWith('/v1/places/')) {
          const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
          return Promise.resolve(
            jsonResponse(makePlaceDetail(placeId, `Bảo tàng ${placeId}`), 200),
          );
        }
        return Promise.resolve(jsonResponse({}, 500));
      }),
    );

    renderPlansPage();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    const arriveInput = screen.getByLabelText(/Giờ đến .* #1/);
    fireEvent.change(arriveInput, { target: { value: '10:30' } });

    expect(
      screen.getByText('Giờ đến và giờ đi phải khác nhau và không được để trống.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cập nhật bản nháp' })).toBeDisabled();
  });

  it('allows overnight stops (leave < arrive), shows (+1 ngày), and keeps Save enabled', async () => {
    const overnightDraft: Plan = {
      ...PLAN_DRAFT,
      schedule: {
        days: [
          {
            date: '2026-12-12',
            stops: [
              {
                placeId: 'p144',
                arrive: '22:00',
                leave: '01:00',
                items: [],
              },
            ],
          },
        ],
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === '/v1/groups')
          return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
        if (url === '/v1/groups/g-1/trips')
          return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
        if (url === '/v1/trips/t-1/plans')
          return Promise.resolve(jsonResponse({ items: [overnightDraft] }, 200));
        if (url === '/v1/plans/p-1/reports')
          return Promise.resolve(jsonResponse({ items: [] }, 200));
        if (url.startsWith('/v1/places/')) {
          const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
          return Promise.resolve(jsonResponse(makePlaceDetail(placeId, 'Phố đi bộ Bùi Viện'), 200));
        }
        return Promise.resolve(jsonResponse({}, 500));
      }),
    );

    renderPlansPage();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    expect(screen.getByText('(+1 ngày)')).toBeInTheDocument();
    expect(
      screen.queryByText('Giờ đến và giờ đi phải khác nhau và không được để trống.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cập nhật bản nháp' })).toBeEnabled();

    const arriveInput = screen.getByLabelText(/Giờ đến .* #1/);
    const leaveInput = screen.getByLabelText(/Giờ đi .* #1/);
    expect(arriveInput).not.toHaveAttribute('max');
    expect(leaveInput).not.toHaveAttribute('min');
  });

  it('hides score badge when proposed place has no score instead of showing —/10', async () => {
    const planWithMixedScores: Plan = {
      ...PLAN_PROPOSED,
      proposedPlaces: [
        { placeId: 'pl-1', reason: 'Có điểm từ model', score: 8.5 },
        { placeId: 'pl-2', reason: 'Không có điểm từ fallback' },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === '/v1/groups')
          return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
        if (url === '/v1/groups/g-1/trips')
          return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
        if (url === '/v1/trips/t-1/plans')
          return Promise.resolve(jsonResponse({ items: [planWithMixedScores] }, 200));
        if (url.startsWith('/v1/places/')) {
          const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
          return Promise.resolve(
            jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200),
          );
        }
        return Promise.resolve(jsonResponse({}, 500));
      }),
    );

    renderPlansPage();

    await waitFor(() => {
      expect(screen.getByText('Điểm: 8.5/10')).toBeInTheDocument();
    });
    expect(screen.getByText('Không có điểm từ fallback')).toBeInTheDocument();
    expect(screen.queryByText(/—\/10/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/^Điểm:/)).toHaveLength(1);
  });

  it('warns on a saved plan when a member lowered their spending cap below their saved share', async () => {
    const groupWithLowerCap: Group = {
      ...GROUP_SAIGON,
      members: [
        { userId: 'u-an', displayName: 'An', spendingCapVnd: 30_000, isOwner: true },
        { userId: 'u-binh', displayName: 'Bình', spendingCapVnd: 300_000, isOwner: false },
      ],
    };
    const savedPlan: Plan = {
      ...PLAN_DRAFT,
      status: 'saved',
      revision: 3,
      warnings: [],
      savedAt: '2026-12-08T10:08:00+07:00',
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url === '/v1/groups') {
          return Promise.resolve(jsonResponse({ items: [groupWithLowerCap] }, 200));
        }
        if (url === '/v1/groups/g-1/trips') {
          return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
        }
        if (url === '/v1/trips/t-1/plans') {
          return Promise.resolve(jsonResponse({ items: [savedPlan] }, 200));
        }
        if (url === '/v1/plans/p-1/reports') {
          return Promise.resolve(jsonResponse({ items: [] }, 200));
        }
        if (url.startsWith('/v1/places/')) {
          const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
          return Promise.resolve(
            jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200),
          );
        }
        return Promise.resolve(jsonResponse({}, 500));
      }),
    );

    renderPlansPage();

    const warningTitle = await screen.findByText(
      'Cảnh báo vượt mức trần chi tiêu mới trên lịch trình đã lưu',
    );
    const alertBox = warningTitle.closest('[role="alert"]');
    expect(alertBox).not.toBeNull();
    expect(alertBox).toHaveTextContent('An: 40.000 ₫ (mức trần mới: 30.000 ₫)');
    expect(alertBox).not.toHaveTextContent('Bình');

    // The plan stays saved.
    expect(screen.getByText('Đã Save · Công khai nhóm')).toBeInTheDocument();

    // Only the member above their new cap is highlighted in the cost list.
    const costList = screen.getByLabelText('Chi tiêu dự kiến').querySelector('.cost-member-list');
    const items = costList ? Array.from(costList.querySelectorAll('li')) : [];
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveClass('over-cap-item');
    expect(items[1]).not.toHaveClass('over-cap-item');
  });

  it('does not warn on a saved plan when every member share is at or below their cap', async () => {
    const groupAtCap: Group = {
      ...GROUP_SAIGON,
      members: [
        { userId: 'u-an', displayName: 'An', spendingCapVnd: 40_000, isOwner: true },
        { userId: 'u-binh', displayName: 'Bình', spendingCapVnd: null, isOwner: false },
      ],
    };
    const savedPlan: Plan = {
      ...PLAN_DRAFT,
      status: 'saved',
      revision: 3,
      warnings: [],
      savedAt: '2026-12-08T10:08:00+07:00',
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url === '/v1/groups') {
          return Promise.resolve(jsonResponse({ items: [groupAtCap] }, 200));
        }
        if (url === '/v1/groups/g-1/trips') {
          return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
        }
        if (url === '/v1/trips/t-1/plans') {
          return Promise.resolve(jsonResponse({ items: [savedPlan] }, 200));
        }
        if (url === '/v1/plans/p-1/reports') {
          return Promise.resolve(jsonResponse({ items: [] }, 200));
        }
        if (url.startsWith('/v1/places/')) {
          const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
          return Promise.resolve(
            jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200),
          );
        }
        return Promise.resolve(jsonResponse({}, 500));
      }),
    );

    renderPlansPage();

    await waitFor(() => {
      expect(screen.getByText('Đã Save · Công khai nhóm')).toBeInTheDocument();
    });
    expect(
      screen.queryByText('Cảnh báo vượt mức trần chi tiêu mới trên lịch trình đã lưu'),
    ).not.toBeInTheDocument();
    const costList = screen.getByLabelText('Chi tiêu dự kiến').querySelector('.cost-member-list');
    const items = costList ? Array.from(costList.querySelectorAll('li')) : [];
    expect(items).toHaveLength(2);
    expect(items[0]).not.toHaveClass('over-cap-item');
    expect(items[1]).not.toHaveClass('over-cap-item');
  });

  it('refreshes the schedule after conflict when two writes happen in the same second', async () => {
    const saved: Plan = {
      ...PLAN_DRAFT,
      status: 'saved',
      revision: 5,
      warnings: [],
      updatedAt: '2026-12-08T10:06:00+07:00',
    };
    const byBinhSameSecond: Plan = {
      ...saved,
      revision: 6,
      updatedBy: 'u-binh',
      schedule: {
        days: [
          {
            date: '2026-12-12',
            stops: [{ placeId: 'pl-3', arrive: '14:00', leave: '15:00', items: [] }],
          },
        ],
      },
      updatedAt: saved.updatedAt,
    };

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';
      if (url === '/v1/groups')
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      if (url === '/v1/groups/g-1/trips') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans')
        return Promise.resolve(jsonResponse({ items: [saved] }, 200));
      if (url === '/v1/plans/p-1/reports') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      if (url === '/v1/plans/p-1' && method === 'PUT') {
        return Promise.resolve(
          jsonResponse(
            {
              type: PROBLEM_TYPES.editConflict,
              title: 'Edit conflict',
              status: 409,
              detail: 'The schedule changed after revision 5.',
              currentPlan: byBinhSameSecond,
            },
            409,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa lịch trình cùng nhóm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi cho nhóm' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xem bản mới của nhóm' }));

    await waitFor(() => {
      expect(screen.getByText(/Bản #6, sửa lần cuối bởi Bình/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/đã sửa lịch trình này trước bạn/)).not.toBeInTheDocument();
    expect(screen.getByText(/14:00/)).toBeInTheDocument();
    expect(screen.queryByText(/#2 · /)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sửa lịch trình cùng nhóm' })).toBeInTheDocument();
  });

  it('supports drag-and-drop reordering within a day and across days in manual mode', async () => {
    const manualMultiDay: Plan = {
      ...PLAN_DRAFT,
      id: 'p-dnd',
      mode: 'manual',
      status: 'draft',
      warnings: [],
      schedule: {
        days: [
          {
            date: '2026-12-12',
            stops: [
              { placeId: 'pl-1', arrive: '09:00', leave: '10:30', items: [] },
              { placeId: 'pl-3', arrive: '11:00', leave: '12:30', items: [] },
            ],
          },
          {
            date: '2026-12-13',
            stops: [],
          },
        ],
      },
    };
    const savedBodies: unknown[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = init?.method ?? 'GET';
      if (url === '/v1/groups')
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      if (url === '/v1/groups/g-1/trips') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans') {
        return Promise.resolve(jsonResponse({ items: [manualMultiDay] }, 200));
      }
      if (url === '/v1/plans/p-dnd/reports') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      if (url === '/v1/plans/p-dnd/save' && method === 'POST') {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as {
          schedule: Plan['schedule'];
        };
        savedBodies.push(body);
        return Promise.resolve(
          jsonResponse(
            {
              ...manualMultiDay,
              status: 'saved',
              schedule: body.schedule,
              savedAt: '2026-12-08T10:15:00+07:00',
            },
            200,
          ),
        );
      }
      return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url}` }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-1' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: '#2 · Địa điểm pl-3' })).toBeInTheDocument();
    });

    // Drag stop #2 (pl-3) onto stop #1 (pl-1) in Day 1: order swaps and time slots swap.
    const firstCard = screen
      .getByRole('heading', { name: '#1 · Địa điểm pl-1' })
      .closest('article');
    const secondCard = screen
      .getByRole('heading', { name: '#2 · Địa điểm pl-3' })
      .closest('article');
    if (firstCard === null || secondCard === null) throw new Error('Expected two stop cards');
    expect(firstCard).toHaveAttribute('draggable', 'true');
    expect(secondCard).toHaveAttribute('draggable', 'true');

    fireEvent.dragStart(secondCard);
    fireEvent.dragOver(firstCard);
    fireEvent.drop(firstCard);
    fireEvent.dragEnd(secondCard);

    expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-3' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '#2 · Địa điểm pl-1' })).toBeInTheDocument();
    expect(screen.getByLabelText('Giờ đến Địa điểm pl-3 #1')).toHaveValue('09:00');
    expect(screen.getByLabelText('Giờ đi Địa điểm pl-3 #1')).toHaveValue('10:30');
    expect(screen.getByLabelText('Giờ đến Địa điểm pl-1 #2')).toHaveValue('11:00');
    expect(screen.getByLabelText('Giờ đi Địa điểm pl-1 #2')).toHaveValue('12:30');

    // Drag stop #2 (pl-1) from Day 1 onto empty Day 2 container.
    const movedCard = screen
      .getByRole('heading', { name: '#2 · Địa điểm pl-1' })
      .closest('article');
    const dayTwo = screen
      .getByRole('heading', { name: /Ngày 2 · 2026-12-13/ })
      .closest('.schedule-day');
    if (movedCard === null || dayTwo === null) throw new Error('Expected card and Day 2 container');

    fireEvent.dragStart(movedCard);
    fireEvent.dragOver(dayTwo);
    fireEvent.drop(dayTwo);
    fireEvent.dragEnd(movedCard);

    expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-3' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-1' })).toBeInTheDocument();
    expect(screen.getByLabelText('Chuyển ngày cho Địa điểm pl-1 #1')).toHaveValue('1');

    // Save and confirm the reordered schedule is sent to the server.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByText('Đã Save · Công khai nhóm')).toBeInTheDocument();
    });
    expect(savedBodies).toEqual([
      {
        schedule: {
          days: [
            {
              date: '2026-12-12',
              stops: [{ placeId: 'pl-3', arrive: '09:00', leave: '10:30', items: [] }],
            },
            {
              date: '2026-12-13',
              stops: [{ placeId: 'pl-1', arrive: '11:00', leave: '12:30', items: [] }],
            },
          ],
        },
      },
    ]);
  });

  it('supports keyboard buttons (up/down and day switch) and suggests non-overlapping times', async () => {
    const multiDayDraft: Plan = {
      ...PLAN_DRAFT,
      id: 'p-kbd',
      status: 'draft',
      warnings: [],
      schedule: {
        days: [
          {
            date: '2026-12-12',
            stops: [
              { placeId: 'pl-1', arrive: '09:00', leave: '10:30', items: [] },
              { placeId: 'pl-3', arrive: '11:00', leave: '12:30', items: [] },
            ],
          },
          {
            date: '2026-12-13',
            stops: [{ placeId: 'pl-4', arrive: '10:00', leave: '11:30', items: [] }],
          },
        ],
      },
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url === '/v1/groups')
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      if (url === '/v1/groups/g-1/trips') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans') {
        return Promise.resolve(jsonResponse({ items: [multiDayDraft] }, 200));
      }
      if (url === '/v1/plans/p-kbd/reports') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      return Promise.resolve(jsonResponse({}, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-1' })).toBeInTheDocument();
    });

    // First stop cannot move up; second stop cannot move down.
    expect(screen.getByRole('button', { name: 'Di chuyển Địa điểm pl-1 lên' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Di chuyển Địa điểm pl-3 xuống' })).toBeDisabled();

    // Move pl-1 down using keyboard button -> swaps with pl-3 and swaps time slots.
    fireEvent.click(screen.getByRole('button', { name: 'Di chuyển Địa điểm pl-1 xuống' }));
    expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-3' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '#2 · Địa điểm pl-1' })).toBeInTheDocument();
    expect(screen.getByLabelText('Giờ đến Địa điểm pl-1 #2')).toHaveValue('11:00');
    expect(screen.getByLabelText('Giờ đi Địa điểm pl-1 #2')).toHaveValue('12:30');

    // Move pl-1 (11:00-12:30, 90m) to Day 2 where pl-4 ends at 11:30 -> suggests 12:00-13:30.
    fireEvent.change(screen.getByLabelText('Chuyển ngày cho Địa điểm pl-1 #2'), {
      target: { value: '1' },
    });
    expect(screen.getByRole('heading', { name: '#2 · Địa điểm pl-1' })).toBeInTheDocument();
    expect(screen.getByLabelText('Giờ đến Địa điểm pl-1 #2')).toHaveValue('12:00');
    expect(screen.getByLabelText('Giờ đi Địa điểm pl-1 #2')).toHaveValue('13:30');
  });

  it('enables drag-and-drop only while editing a saved plan together', async () => {
    const saved: Plan = { ...PLAN_DRAFT, status: 'saved', revision: 2, warnings: [] };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url === '/v1/groups')
        return Promise.resolve(jsonResponse({ items: [GROUP_SAIGON] }, 200));
      if (url === '/v1/groups/g-1/trips') {
        return Promise.resolve(jsonResponse({ items: [TRIP_1] }, 200));
      }
      if (url === '/v1/trips/t-1/plans') {
        return Promise.resolve(jsonResponse({ items: [saved] }, 200));
      }
      if (url === '/v1/plans/p-1/reports') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.startsWith('/v1/places/')) {
        const placeId = decodeURIComponent(url.slice('/v1/places/'.length));
        return Promise.resolve(jsonResponse(makePlaceDetail(placeId, `Địa điểm ${placeId}`), 200));
      }
      return Promise.resolve(jsonResponse({}, 500));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPlansPage();
    const editButton = await screen.findByRole('button', { name: 'Sửa lịch trình cùng nhóm' });
    const cardBefore = screen.getByRole('heading', { name: /#1 · / }).closest('article');
    expect(cardBefore).toHaveAttribute('draggable', 'false');
    expect(screen.queryByRole('button', { name: /Di chuyển .* xuống/ })).not.toBeInTheDocument();

    fireEvent.click(editButton);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-1' })).toBeInTheDocument();
    });
    const cardWhileEditing = screen
      .getByRole('heading', { name: '#1 · Địa điểm pl-1' })
      .closest('article');
    expect(cardWhileEditing).toHaveAttribute('draggable', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Di chuyển Địa điểm pl-1 xuống' }));
    expect(screen.getByRole('heading', { name: '#1 · Địa điểm pl-3' })).toBeInTheDocument();
  });
});
