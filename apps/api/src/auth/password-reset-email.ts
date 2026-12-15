import nodemailer from 'nodemailer';

export type PasswordResetMailer = (recipient: string, token: string) => Promise<void>;

export class PasswordResetProviderError extends Error {
  constructor(readonly status: number) {
    super(`Email provider returned HTTP ${String(status)}.`);
  }
}

export class GmailPasswordResetError extends Error {
  constructor(readonly reason: 'authentication' | 'delivery') {
    super('Gmail password reset email failed.');
  }
}

function resetMessage(publicOrigin: string, token: string) {
  const link = new URL('/reset-password', publicOrigin);
  link.hash = token;
  return {
    subject: 'Đặt lại mật khẩu AI Travel Planner',
    text: [
      'Mở liên kết sau để đặt lại mật khẩu AI Travel Planner:',
      link.href,
      'Liên kết có hiệu lực trong 30 phút và chỉ dùng được một lần.',
      'Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.',
    ].join('\n\n'),
  };
}

export function createGmailPasswordResetMailer({
  publicOrigin,
  user,
  appPassword,
}: {
  publicOrigin: string;
  user: string;
  appPassword: string;
}): PasswordResetMailer {
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass: appPassword },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
  });
  return async (recipient, token) => {
    try {
      await transport.sendMail({ from: user, to: recipient, ...resetMessage(publicOrigin, token) });
    } catch (error) {
      const isAuthError = error instanceof Error && 'code' in error && error.code === 'EAUTH';
      throw new GmailPasswordResetError(isAuthError ? 'authentication' : 'delivery');
    }
  };
}

interface ResetEmailOptions {
  publicOrigin: string;
  apiKey: string;
  from: string;
}

export function createPasswordResetMailer(
  { publicOrigin, apiKey, from }: ResetEmailOptions,
  send: typeof fetch = fetch,
): PasswordResetMailer {
  return async (recipient, token) => {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [recipient],
        ...resetMessage(publicOrigin, token),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new PasswordResetProviderError(response.status);
  };
}
