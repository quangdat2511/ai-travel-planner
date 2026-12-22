import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { type AuthSession, loadAccountFromMe } from '../src/api/auth.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { Footer } from '../src/components/Footer.js';
import { Layout } from '../src/components/Layout.js';

describe('Footer', () => {
  it('credits OpenStreetMap (ODbL), OSRM, Wikimedia Commons, and Open-Meteo (CC BY 4.0)', () => {
    render(<Footer />);
    const footer = screen.getByRole('contentinfo', { name: 'Nguồn dữ liệu' });

    expect(footer).toHaveTextContent('OpenStreetMap');
    expect(footer).toHaveTextContent('ODbL');
    expect(footer).toHaveTextContent('OSRM');
    expect(footer).toHaveTextContent('Wikimedia Commons');
    expect(footer).toHaveTextContent('Open-Meteo');
    expect(footer).toHaveTextContent('CC BY 4.0');
  });

  it('shows the short commit of the deploy from the page meta tag, linked to the commit', () => {
    const commit = '8c03e25b7e0f4d6a9c1b2e3f4a5b6c7d8e9f0a1b';
    const meta = document.createElement('meta');
    meta.name = 'atp-commit';
    meta.content = commit;
    document.head.append(meta);
    try {
      render(<Footer />);
      expect(screen.getByRole('link', { name: '8c03e25' })).toHaveAttribute(
        'href',
        `https://github.com/quangdat2511/ai-travel-planner/commit/${commit}`,
      );
      expect(screen.getByText(/Phiên bản/)).toBeVisible();
    } finally {
      meta.remove();
    }
  });

  it('shows no version without the meta tag, or with a value that is not a full hash', () => {
    const { unmount } = render(<Footer />);
    expect(screen.queryByText(/Phiên bản/)).not.toBeInTheDocument();
    unmount();

    const meta = document.createElement('meta');
    meta.name = 'atp-commit';
    meta.content = '8c03e25';
    document.head.append(meta);
    try {
      render(<Footer />);
      expect(screen.queryByText(/Phiên bản/)).not.toBeInTheDocument();
    } finally {
      meta.remove();
    }
  });
});

describe('App and AuthProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders the home shell anonymously without making uncontracted network requests', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    expect(
      screen.getByRole('heading', { name: /Lập kế hoạch cuối tuần tại TP\. Hồ Chí Minh/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('contentinfo', { name: 'Nguồn dữ liệu' })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Chưa đăng nhập')).toBeInTheDocument();
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to anonymous without crashing when /v1/me returns 200 HTML', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html><body>Login page</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      ),
    );

    render(
      <AuthProvider loadSession={loadAccountFromMe}>
        <Layout>
          <div>Home</div>
        </Layout>
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Chưa đăng nhập')).toBeInTheDocument();
    });
  });

  it('falls back to anonymous without crashing when /v1/me returns 204 No Content', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    render(
      <AuthProvider loadSession={loadAccountFromMe}>
        <Layout>
          <div>Home</div>
        </Layout>
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Chưa đăng nhập')).toBeInTheDocument();
    });
  });

  it('clears the client session when sign-out fails with a network error', async () => {
    const account: AuthSession = {
      id: 'u-an',
      email: 'an@example.com',
      displayName: 'An',
      role: 'traveler',
      interests: [],
      createdAt: '2026-12-05T14:00:00+07:00',
    };
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Network down')));

    render(
      <AuthProvider loadSession={() => Promise.resolve(account)}>
        <Layout>
          <div>Home</div>
        </Layout>
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Đã đăng nhập (traveler)')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));

    await waitFor(() => {
      expect(screen.getByText('Chưa đăng nhập')).toBeInTheDocument();
    });
  });

  it('restores the session from /v1/me on initial mount when the session hint cookie is set', async () => {
    const account: AuthSession = {
      id: 'u-an',
      email: 'an@example.com',
      displayName: 'An',
      role: 'traveler',
      interests: ['history'],
      createdAt: '2026-12-05T14:00:00+07:00',
    };
    document.cookie = 'atp_logged_in=1; path=/';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(account), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    render(
      <AuthProvider>
        <Layout>
          <div>Home</div>
        </Layout>
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Đã đăng nhập (traveler)')).toBeInTheDocument();
    });
    document.cookie = 'atp_logged_in=; Max-Age=0; path=/';
  });
});
