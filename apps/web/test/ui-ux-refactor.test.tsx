import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '../src/api/auth.js';
import type { Group } from '../src/api/groups.js';
import type { Trip } from '../src/api/plans.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { GroupsPage } from '../src/pages/GroupsPage.js';
import { PlansPage } from '../src/pages/PlansPage.js';

const USER: AuthSession = {
  id: 'u-an',
  email: 'an@example.com',
  displayName: 'An',
  role: 'traveler',
  interests: ['food'],
  createdAt: '2026-12-01T00:00:00+07:00',
};

const GROUPS: Group[] = [
  {
    id: 'g-1',
    name: 'Nhóm Một',
    budgetVnd: 2_000_000,
    ownerId: 'u-an',
    createdAt: '2026-12-01T00:00:00+07:00',
    members: [
      { userId: 'u-an', displayName: 'An', spendingCapVnd: 800_000, isOwner: true },
      { userId: 'u-binh', displayName: 'Bình', spendingCapVnd: 500_000, isOwner: false },
    ],
  },
  {
    id: 'g-2',
    name: 'Nhóm Hai',
    budgetVnd: 4_500_000,
    ownerId: 'u-an',
    createdAt: '2026-12-02T00:00:00+07:00',
    members: [
      { userId: 'u-an', displayName: 'An', spendingCapVnd: 1_200_000, isOwner: true },
      { userId: 'u-binh', displayName: 'Bình', spendingCapVnd: 900_000, isOwner: false },
    ],
  },
];

const EXISTING_TRIPS: Trip[] = [
  {
    id: 't-1',
    groupId: 'g-1',
    title: 'Chuyến đi sẵn có',
    startDate: '2026-12-12',
    endDate: '2026-12-13',
    createdBy: 'u-an',
    createdAt: '2026-12-01T00:00:00+07:00',
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('UI/UX refactor bug fixes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('preserves the selected group across reloads and displays overall spending cap summary on GroupsPage', async () => {
    window.history.replaceState(null, '', '/groups');
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/v1/groups')) return Promise.resolve(jsonResponse({ items: GROUPS }));
        if (url.endsWith('/v1/groups/g-2')) return Promise.resolve(jsonResponse(GROUPS[1]));
        if (url.endsWith('/v1/groups/g-1')) return Promise.resolve(jsonResponse(GROUPS[0]));
        return Promise.resolve(jsonResponse({ items: [] }));
      }),
    );

    const firstRender = render(
      <AuthProvider loadSession={() => Promise.resolve(USER)}>
        <GroupsPage onGoToAuth={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Nhóm Một' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Nhóm Hai/ }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Nhóm Hai' })).toBeInTheDocument();
    });

    // Overall budget & spending cap ceiling summary is visibly displayed.
    const summary = screen.getByLabelText('Tổng quan ngân sách và mức trần nhóm');
    expect(summary).toHaveTextContent('4.500.000');
    expect(summary).toHaveTextContent('2.100.000');
    expect(summary).toHaveTextContent('900.000');
    expect(window.location.search).toContain('group=g-2');

    // Simulate a full page reload by unmounting and remounting GroupsPage.
    firstRender.unmount();

    render(
      <AuthProvider loadSession={() => Promise.resolve(USER)}>
        <GroupsPage onGoToAuth={vi.fn()} />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Nhóm Hai' })).toBeInTheDocument();
    });
  });

  it('offers a direct button to create a new trip on PlansPage without opening the combobox', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/v1/groups'))
          return Promise.resolve(jsonResponse({ items: [GROUPS[0]] }));
        if (url.endsWith('/v1/groups/g-1/trips')) {
          return Promise.resolve(jsonResponse({ items: EXISTING_TRIPS }));
        }
        if (url.endsWith('/v1/trips/t-1/plans')) {
          return Promise.resolve(jsonResponse({ items: [] }));
        }
        return Promise.resolve(jsonResponse({ items: [] }));
      }),
    );

    render(
      <AuthProvider loadSession={() => Promise.resolve(USER)}>
        <PlansPage onGoToAuth={vi.fn()} onGoToGroups={vi.fn()} />
      </AuthProvider>,
    );

    const createTripBtn = await screen.findByRole('button', { name: 'Tạo chuyến đi mới' });
    expect(screen.queryByLabelText('Tên chuyến đi')).not.toBeInTheDocument();

    fireEvent.click(createTripBtn);

    expect(screen.getByLabelText('Tên chuyến đi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quay lại chuyến đi có sẵn' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Quay lại chuyến đi có sẵn' }));
    expect(screen.queryByLabelText('Tên chuyến đi')).not.toBeInTheDocument();
  });
});
