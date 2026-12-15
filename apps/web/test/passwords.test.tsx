import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { setAuthToken } from '../src/api/client.js';
import { PROBLEM_TYPES } from '../src/api/problem.js';

const TOKEN = 'x'.repeat(43);
const NEW_PASSWORD = '  a long new password  ';
const OLD_PASSWORD = 'old password';
const ACCOUNT = {
  id: 'u-an',
  email: 'an@example.com',
  displayName: 'An',
  role: 'traveler',
  interests: [],
  createdAt: '2026-12-14T14:00:00+07:00',
};

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function problem(type: string, status: number) {
  return Response.json({ type, status, title: 'Problem', detail: 'Test problem' }, { status });
}

function setup(path: string) {
  window.history.replaceState(null, '', path);
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  render(<App />);
  return fetchMock;
}

function expectRequest(
  fetchMock: ReturnType<typeof setup>,
  index: number,
  path: string,
  body: unknown,
) {
  const [requestedPath, options] = fetchMock.mock.calls[index] ?? [];
  expect(requestedPath).toBe(path);
  expect(options).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  return new Headers(options?.headers);
}

describe('password recovery and change screens', () => {
  beforeEach(() => {
    document.cookie = 'atp_logged_in=; Max-Age=0; path=/';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setAuthToken(null);
    window.history.replaceState(null, '', '/');
  });

  it('opens recovery from sign-in and presents the same confirmation for any email', async () => {
    const fetchMock = setup('/account');
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));
    fireEvent.click(await screen.findByRole('link', { name: 'Quên mật khẩu?' }));
    expect(window.location.pathname).toBe('/forgot-password');
    fill('Email', ACCOUNT.email);
    click('Gửi liên kết đặt lại');
    expect(await screen.findByText(/Nếu email này đã được đăng ký/)).toBeInTheDocument();
    expectRequest(fetchMock, 0, '/v1/auth/forgot-password', { email: ACCOUNT.email });
    click('Quay lại đăng nhập');
    expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument();
  });

  it('displays an email delivery configuration error and permits retry', async () => {
    const fetchMock = setup('/forgot-password');
    fetchMock.mockResolvedValueOnce(problem(PROBLEM_TYPES.passwordRecoveryUnavailable, 503));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));
    fill('Email', ACCOUNT.email);
    click('Gửi liên kết đặt lại');
    expect(await screen.findByRole('alert')).toHaveAttribute(
      'data-problem-kind',
      'passwordRecoveryUnavailable',
    );
    click('Gửi liên kết đặt lại');
    expect(await screen.findByText(/Nếu email này đã được đăng ký/)).toBeInTheDocument();
  });

  it('removes the reset fragment, checks length and confirmation, and submits the password verbatim', async () => {
    const fetchMock = setup(`/reset-password#${TOKEN}`);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(window.location.href).not.toContain(TOKEN);
    fill('Mật khẩu mới', 'short');
    fill('Nhập lại mật khẩu mới', 'short');
    click('Đặt lại mật khẩu');
    expect(await screen.findByRole('alert')).toHaveTextContent('từ 8 đến 128 ký tự');
    fill('Mật khẩu mới', NEW_PASSWORD);
    click('Đặt lại mật khẩu');
    expect(await screen.findByRole('alert')).toHaveTextContent('Hai mật khẩu mới không khớp');
    expect(fetchMock).not.toHaveBeenCalled();
    fill('Nhập lại mật khẩu mới', NEW_PASSWORD);
    click('Đặt lại mật khẩu');
    expect(await screen.findByText(/Đã đặt lại mật khẩu/)).toBeInTheDocument();
    expectRequest(fetchMock, 0, '/v1/auth/reset-password', {
      token: TOKEN,
      newPassword: NEW_PASSWORD,
    });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    click('Quay lại đăng nhập');
    expect(window.location.pathname).toBe('/account');
  });

  it('allows an expired link to request a fresh link', async () => {
    const fetchMock = setup(`/reset-password#${TOKEN}`);
    fetchMock.mockResolvedValueOnce(problem(PROBLEM_TYPES.invalidResetToken, 400));
    fill('Mật khẩu mới', NEW_PASSWORD);
    fill('Nhập lại mật khẩu mới', NEW_PASSWORD);
    click('Đặt lại mật khẩu');
    expect(await screen.findByRole('alert')).toHaveAttribute(
      'data-problem-kind',
      'invalidResetToken',
    );
    click('Yêu cầu liên kết mới');
    expect(window.location.pathname).toBe('/forgot-password');
  });

  it('shows recovery guidance for a reset page without a valid fragment', async () => {
    const fetchMock = setup('/reset-password#malformed');
    expect(await screen.findByRole('alert')).toHaveTextContent('Liên kết đặt lại không hợp lệ');
    expect(window.location.hash).toBe('');
    expect(screen.queryByLabelText('Mật khẩu mới', { exact: true })).toBeNull();
    click('Yêu cầu liên kết mới');
    expect(window.location.pathname).toBe('/forgot-password');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the profile open when the current password is wrong and clears the session after a change', async () => {
    const fetchMock = setup('/account');
    fetchMock.mockResolvedValueOnce(
      Response.json({ token: 'session-one', expiresAt: 'test', account: ACCOUNT }),
    );
    fetchMock.mockResolvedValueOnce(problem(PROBLEM_TYPES.invalidCurrentPassword, 401));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fetchMock.mockResolvedValueOnce(
      Response.json({ token: 'session-two', expiresAt: 'test', account: ACCOUNT }),
    );
    await screen.findByRole('heading', { name: 'Đăng nhập' });
    fill('Email', ACCOUNT.email);
    fill('Mật khẩu', OLD_PASSWORD);
    click('Đăng nhập');
    await screen.findByRole('heading', { name: 'Đổi mật khẩu' });
    fill('Mật khẩu hiện tại', 'wrong current password');
    fill('Mật khẩu mới', NEW_PASSWORD);
    fill('Nhập lại mật khẩu mới', NEW_PASSWORD);
    const passwordVisibility = screen.getByRole('checkbox', { name: 'Hiện mật khẩu' });
    expect(screen.getByLabelText('Mật khẩu hiện tại')).toHaveAttribute('type', 'password');
    fireEvent.click(passwordVisibility);
    expect(screen.getByLabelText('Mật khẩu hiện tại')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Mật khẩu mới', { exact: true })).toHaveValue(NEW_PASSWORD);
    fireEvent.click(passwordVisibility);
    expect(screen.getByLabelText('Mật khẩu hiện tại')).toHaveAttribute('type', 'password');
    click('Đổi mật khẩu');
    expect(await screen.findByRole('alert')).toHaveAttribute(
      'data-problem-kind',
      'invalidCurrentPassword',
    );
    fill('Mật khẩu hiện tại', OLD_PASSWORD);
    click('Đổi mật khẩu');
    expect(await screen.findByText(/Đã đổi mật khẩu/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Đổi mật khẩu' })).toBeNull();
    expect(
      expectRequest(fetchMock, 2, '/v1/auth/change-password', {
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
      }).get('Authorization'),
    ).toBe('Bearer session-one');
    fill('Mật khẩu', NEW_PASSWORD);
    click('Đăng nhập');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Đổi mật khẩu' })).toBeInTheDocument();
    });
    expect(
      expectRequest(fetchMock, 3, '/v1/auth/sign-in', {
        email: ACCOUNT.email,
        password: NEW_PASSWORD,
      }).get('Authorization'),
    ).toBeNull();
  });
});
