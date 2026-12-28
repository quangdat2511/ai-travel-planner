import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '../src/api/auth.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { CompanionsPage } from '../src/pages/CompanionsPage.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const SESSION: AuthSession = {
  id: 'u-an',
  email: 'an@example.com',
  displayName: 'An',
  role: 'traveler',
  interests: ['history', 'street_food'],
  createdAt: '2026-12-05T14:00:00+07:00',
};

describe('CompanionsPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = 'atp_logged_in=; Max-Age=0; path=/';
  });

  it('prompts anonymous visitors to sign in', async () => {
    const onGoToAuth = vi.fn();
    render(
      <AuthProvider>
        <CompanionsPage onGoToAuth={onGoToAuth} />
      </AuthProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Đăng nhập/i }));
    expect(onGoToAuth).toHaveBeenCalledTimes(1);
  });

  it('supports opt-in toggle, AI match list, reporting, and blocking', async () => {
    document.cookie = 'atp_logged_in=1; path=/';
    let optIn = false;
    let blocked = false;

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
      const method = init?.method ?? 'GET';

      if (url === '/v1/me') return Promise.resolve(jsonResponse(SESSION));
      if (url === '/v1/companions/settings' && method === 'GET') {
        return Promise.resolve(jsonResponse({ optIn }));
      }
      if (url === '/v1/companions/settings' && method === 'PUT') {
        optIn = true;
        return Promise.resolve(jsonResponse({ optIn: true }));
      }
      if (url === '/v1/companions' && method === 'GET') {
        return Promise.resolve(
          jsonResponse({
            items: blocked
              ? []
              : [
                  {
                    userId: 'u-binh',
                    displayName: 'Binh',
                    interests: ['history'],
                    matchScore: 90,
                    matchReason: 'Cùng thích lịch sử.',
                    matchSource: 'ai',
                  },
                ],
          }),
        );
      }
      if (url === '/v1/companions/blocks' && method === 'GET') {
        return Promise.resolve(
          jsonResponse({
            items: blocked
              ? [{ userId: 'u-binh', displayName: 'Binh', createdAt: '2026-12-22T14:00:00+07:00' }]
              : [],
          }),
        );
      }
      if (url === '/v1/companions/u-binh/report' && method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            {
              id: 'cr-1',
              reporterId: 'u-an',
              reportedId: 'u-binh',
              reason: 'spam',
              note: 'Spamming',
              createdAt: '2026-12-22T14:05:00+07:00',
            },
            201,
          ),
        );
      }
      if (url === '/v1/companions/u-binh/block' && method === 'POST') {
        blocked = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === '/v1/companions/u-binh/block' && method === 'DELETE') {
        blocked = false;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <CompanionsPage onGoToAuth={vi.fn()} />
      </AuthProvider>,
    );

    expect(await screen.findByText('Binh')).toBeInTheDocument();
    expect(screen.getByText(/90\/100/)).toBeInTheDocument();
    expect(screen.getByText('Cùng thích lịch sử.')).toBeInTheDocument();

    // Toggle opt-in
    const checkbox = screen.getByRole('checkbox');
    fireEvent.click(checkbox);
    await waitFor(() => {
      expect(screen.getByText('Đã bật hiển thị tìm bạn đồng hành.')).toBeInTheDocument();
    });

    // Report Binh
    fireEvent.click(screen.getByRole('button', { name: 'Báo cáo' }));
    fireEvent.change(screen.getByLabelText('Ghi chú (tùy chọn)'), {
      target: { value: 'Spamming' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    await waitFor(() => {
      expect(screen.getByText('Đã gửi báo cáo người dùng.')).toBeInTheDocument();
    });

    // Block Binh
    fireEvent.click(screen.getByRole('button', { name: 'Chặn' }));
    await waitFor(() => {
      expect(screen.getByText('Danh sách đã chặn (1)')).toBeInTheDocument();
    });

    // Unblock Binh
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chặn' }));
    await waitFor(() => {
      expect(screen.getByText('Danh sách đã chặn (0)')).toBeInTheDocument();
    });
  });

  it('says that it computes the scores while the first list loads, not that nobody matches', async () => {
    let answerList: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn((input: string) => {
      if (input === '/v1/companions/settings')
        return Promise.resolve(jsonResponse({ optIn: true }));
      if (input === '/v1/companions/blocks') return Promise.resolve(jsonResponse({ items: [] }));
      if (input === '/v1/companions') {
        return new Promise<Response>((resolve) => {
          answerList = resolve;
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${input}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(SESSION)}>
        <CompanionsPage onGoToAuth={vi.fn()} />
      </AuthProvider>,
    );

    expect(await screen.findByText('Đang tính điểm ghép...')).toBeInTheDocument();
    expect(screen.queryByText(/Hiện chưa có bạn đồng hành nào/)).toBeNull();
    expect(screen.queryByText('Bạn chưa chặn ai.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Đang tải...' })).toBeDisabled();
    // The box is not a real answer yet, and a late answer would undo a click on it.
    expect(screen.getByRole('checkbox')).toBeDisabled();

    answerList(jsonResponse({ items: [] }));

    expect(await screen.findByText(/Hiện chưa có bạn đồng hành nào/)).toBeInTheDocument();
    expect(screen.queryByText('Đang tính điểm ghép...')).toBeNull();
    expect(screen.getByRole('button', { name: 'Làm mới' })).toBeEnabled();
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('stops the loading text when the first list fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse({ type: 'internal', title: 'Broken' }, 500))),
    );

    render(
      <AuthProvider loadSession={() => Promise.resolve(SESSION)}>
        <CompanionsPage onGoToAuth={vi.fn()} />
      </AuthProvider>,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Đang tính điểm ghép...')).toBeNull();
    expect(screen.getByRole('button', { name: 'Làm mới' })).toBeEnabled();
  });
});
