import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { PROBLEM_TYPES } from '../src/api/problem';
import { Footer } from '../src/components/Footer';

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
});

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders the home shell and transitions cleanly to anonymous when session endpoint returns 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            type: PROBLEM_TYPES.unauthenticated,
            title: 'Sign-in required',
            status: 401,
            detail: 'Not signed in.',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    );

    render(<App />);

    expect(
      screen.getByRole('heading', { name: /Lập kế hoạch cuối tuần tại TP\. Hồ Chí Minh/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('contentinfo', { name: 'Nguồn dữ liệu' })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Chưa đăng nhập')).toBeInTheDocument();
    });
  });
});
