export type PasswordResetMailer = (recipient: string, token: string) => Promise<void>;

export class PasswordResetProviderError extends Error {
  constructor(readonly status: number) {
    super(`Email provider returned HTTP ${String(status)}.`);
  }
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
    const link = new URL('/reset-password', publicOrigin);
    link.hash = token;
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject: 'Đặt lại mật khẩu AI Travel Planner',
        text: [
          'Mở liên kết sau để đặt lại mật khẩu AI Travel Planner:',
          link.href,
          'Liên kết có hiệu lực trong 30 phút và chỉ dùng được một lần.',
          'Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.',
        ].join('\n\n'),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new PasswordResetProviderError(response.status);
  };
}
