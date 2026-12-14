import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { setAuthToken } from '../src/api/client.js';
import { PROBLEM_TYPES } from '../src/api/problem.js';

const account = {
  id: 'u-an',
  email: 'an@example.com',
  displayName: 'An',
  role: 'traveler',
  interests: [],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const renamePath = '/v1/me/display-name';

async function signIn() {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      token: 'profile-test-session',
      expiresAt: '2026-12-21T14:00:00+07:00',
      account,
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(<App />);

  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: account.email } });
  fireEvent.change(screen.getByLabelText('Mật khẩu', { exact: true }), {
    target: { value: 'some password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
  await screen.findByRole('link', { name: 'Hồ sơ (An)' });
  fetchMock.mockClear();
  return fetchMock;
}

function typeName(name: string) {
  fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: name } });
}

function saveName() {
  fireEvent.click(screen.getByRole('button', { name: 'Lưu tên hiển thị' }));
}

describe('editing the display name', () => {
  beforeEach(() => {
    document.cookie = 'atp_logged_in=; Max-Age=0; path=/';
    window.history.replaceState(null, '', '/account');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setAuthToken(null);
    window.history.replaceState(null, '', '/');
  });

  it('prefills the current name and updates the navigation after submitting', async () => {
    const fetchMock = await signIn();
    fetchMock.mockResolvedValueOnce(Response.json({ ...account, displayName: 'Nguyễn An 🌿' }));
    expect(screen.getByLabelText('Tên hiển thị')).toHaveValue('An');
    expect(screen.getByRole('button', { name: 'Lưu tên hiển thị' })).toBeDisabled();
    typeName(' Nguyễn An 🌿 ');
    saveName();

    expect(await screen.findByText('Đã lưu tên hiển thị.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Hồ sơ (Nguyễn An 🌿)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Tên hiển thị')).toHaveValue('Nguyễn An 🌿');
    const [path, options] = fetchMock.mock.calls[0] ?? [];
    expect(path).toBe(renamePath);
    expect(options).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ displayName: 'Nguyễn An 🌿' }),
    });
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer profile-test-session');
  });

  it('rejects invalid length locally and lets the user retry a failed API save', async () => {
    const fetchMock = await signIn();
    for (const name of ['   ', '🌿'.repeat(61)]) {
      typeName(name);
      saveName();
      expect(screen.getByRole('alert')).toHaveTextContent('Hãy nhập tên từ 1 đến 60 ký tự.');
    }
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          type: PROBLEM_TYPES.internal,
          title: 'Internal error',
          status: 500,
          detail: 'Try again.',
        },
        { status: 500 },
      ),
    );
    const name = '🌿'.repeat(60);
    typeName(name);
    saveName();
    expect(await screen.findByRole('alert')).toHaveAttribute('data-problem-kind', 'internal');
    expect(screen.getByRole('link', { name: 'Hồ sơ (An)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Tên hiển thị')).toHaveValue(name);

    fetchMock.mockResolvedValueOnce(Response.json({ ...account, displayName: name }));
    saveName();
    expect(await screen.findByText('Đã lưu tên hiển thị.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('discards pending name and interest edits independently without saving', async () => {
    const fetchMock = await signIn();
    typeName('Tên đang sửa');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lịch sử' }));
    expect(screen.getByText('1 đã chọn')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hủy đổi tên' }));
    expect(screen.getByLabelText('Tên hiển thị')).toHaveValue(account.displayName);
    expect(screen.getByRole('checkbox', { name: 'Lịch sử' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Hủy thay đổi sở thích' }));
    expect(screen.getByText('0 đã chọn')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Lịch sử' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Lưu sở thích' })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the new name when a concurrent interests response still contains the old name', async () => {
    const fetchMock = await signIn();
    let finishInterests: ((value: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      finishInterests = resolve;
    });
    fetchMock.mockReturnValueOnce(pending);
    fetchMock.mockResolvedValueOnce(Response.json({ ...account, displayName: 'An mới' }));

    fireEvent.click(screen.getByLabelText('Lịch sử'));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sở thích' }));
    typeName('An mới');
    saveName();
    await screen.findByRole('link', { name: 'Hồ sơ (An mới)' });
    if (finishInterests === undefined) throw new Error('Expected a pending interests response.');
    finishInterests(Response.json({ ...account, interests: ['history'] }));

    expect(await screen.findByText('Đã lưu sở thích thành công.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Hồ sơ (An mới)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Lịch sử')).toBeChecked();
  });
});
