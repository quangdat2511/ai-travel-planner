import nodemailer, { type SendMailOptions } from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import { createGmailPasswordResetMailer } from '../../src/auth/password-reset-email.js';
import { loadConfig } from '../../src/config.js';

vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }));

const gmail = {
  GMAIL_USER: 'sender@gmail.com',
  GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop',
  PASSWORD_RESET_PUBLIC_ORIGIN: 'http://localhost:5173',
  CURSOR_SECRET: 'x'.repeat(32),
};

describe('Gmail password reset email', () => {
  it('accepts Gmail settings without a Resend key and removes app password formatting', () => {
    expect(loadConfig(gmail).GMAIL_APP_PASSWORD).toBe('abcdefghijklmnop');
  });

  it('reports missing Gmail settings even with legacy Resend settings', () => {
    expect(() =>
      loadConfig({
        ...gmail,
        GMAIL_APP_PASSWORD: '',
        PASSWORD_RESET_FROM: 'onboarding@resend.dev',
        RESEND_API_KEY: 'test-key',
      }),
    ).toThrow(/GMAIL_APP_PASSWORD/);
  });

  it('sends over TLS from the authenticated account to a different address', async () => {
    const sendMail = vi.fn<(message: SendMailOptions) => Promise<unknown>>().mockResolvedValue({});
    vi.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as unknown as ReturnType<
      typeof nodemailer.createTransport
    >);
    const mailer = createGmailPasswordResetMailer({
      publicOrigin: gmail.PASSWORD_RESET_PUBLIC_ORIGIN,
      user: gmail.GMAIL_USER,
      appPassword: 'abcdefghijklmnop',
    });
    await mailer('traveler@example.com', 'x'.repeat(43));
    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: gmail.GMAIL_USER, pass: 'abcdefghijklmnop' },
      }),
    );
    const message = sendMail.mock.calls[0]?.[0];
    expect(message).toMatchObject({ from: gmail.GMAIL_USER, to: 'traveler@example.com' });
    expect(message?.text).toContain(`http://localhost:5173/reset-password#${'x'.repeat(43)}`);
    sendMail.mockRejectedValue(
      Object.assign(new Error('private SMTP response'), { code: 'EAUTH' }),
    );
    await expect(mailer('traveler@example.com', 'x'.repeat(43))).rejects.toMatchObject({
      reason: 'authentication',
      message: 'Gmail password reset email failed.',
    });
  });
});
