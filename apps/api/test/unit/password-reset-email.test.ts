import { describe, expect, it, vi } from 'vitest';
import { createPasswordResetMailer } from '../../src/auth/password-reset-email.js';
import { loadConfig } from '../../src/config.js';

const settings = {
  CURSOR_SECRET: 'x'.repeat(32),
  PASSWORD_RESET_PUBLIC_ORIGIN: 'https://planner.example',
  PASSWORD_RESET_FROM: 'accounts@example.com',
  RESEND_API_KEY: 'test mail credential',
};

describe('password recovery configuration', () => {
  it('accepts a complete setup with a public or local browser origin', () => {
    expect(loadConfig(settings)).toMatchObject(settings);
    const config = loadConfig({
      ...settings,
      PASSWORD_RESET_PUBLIC_ORIGIN: 'http://localhost:5173',
    });
    expect(config.PASSWORD_RESET_PUBLIC_ORIGIN).toBe('http://localhost:5173');
  });

  it('rejects partial settings without printing their values', () => {
    const partial = { ...settings, PASSWORD_RESET_FROM: '' };
    expect(() => loadConfig(partial)).toThrow(/PASSWORD_RESET_FROM/);
    expect(() => loadConfig(partial)).not.toThrow(settings.RESEND_API_KEY);
  });

  it.each([
    'http://planner.example',
    'https://planner.example/account',
    'https://user:private@planner.example',
    'https://planner.example/?next=account',
    'https://planner.example/#account',
    'not a URL',
  ])('rejects invalid origins', (origin) => {
    const bad = { ...settings, PASSWORD_RESET_PUBLIC_ORIGIN: origin };
    expect(() => loadConfig(bad)).toThrow(/PASSWORD_RESET_PUBLIC_ORIGIN/);
    expect(() => loadConfig(bad)).not.toThrow(origin);
  });
});

describe('password reset email', () => {
  const mailerOptions = {
    publicOrigin: settings.PASSWORD_RESET_PUBLIC_ORIGIN,
    from: settings.PASSWORD_RESET_FROM,
    apiKey: settings.RESEND_API_KEY,
  };

  it('uses the configured origin and sends the token only as a URL fragment', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    const token = 'x'.repeat(43);
    await createPasswordResetMailer(mailerOptions, fetchMock)('an@example.com', token);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    expect(request).toMatchObject({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      redirect: 'error',
    });
    expect(request?.signal).toBeInstanceOf(AbortSignal);
    const body = request?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON email payload.');
    const payload = JSON.parse(body) as { text: string };
    expect(payload).toMatchObject({
      from: settings.PASSWORD_RESET_FROM,
      to: ['an@example.com'],
    });
    expect(payload.text).toContain(
      `${settings.PASSWORD_RESET_PUBLIC_ORIGIN}/reset-password#${token}`,
    );
    expect(body).not.toContain(settings.RESEND_API_KEY);
  });

  it('rejects a provider failure without exposing the response body', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('private provider response', { status: 429 }));
    const mailer = createPasswordResetMailer(mailerOptions, fetchMock);
    await expect(mailer('an@example.com', 'x'.repeat(43))).rejects.toThrow(
      /^Email provider returned HTTP 429\.$/,
    );
  });
});
