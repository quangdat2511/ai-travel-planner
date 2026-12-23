import nodemailer from 'nodemailer';
import type { AlertRecord } from './store.js';
import type { AlertNotifier } from './telemetry.js';

/** Sends each fired alert by email through Gmail, with the Gmail settings of password recovery. */
export function createGmailAlertNotifier({
  user,
  appPassword,
  to,
  opsUrl,
}: {
  user: string;
  appPassword: string;
  to: string;
  opsUrl: string | null;
}): AlertNotifier {
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass: appPassword },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
  });
  return async (alert: AlertRecord) => {
    await transport.sendMail({ from: user, to, ...alertMessage(alert, opsUrl) });
  };
}

/** Resend's own sender. It delivers only to the address of the Resend account that owns the key. */
const RESEND_TEST_SENDER = 'onboarding@resend.dev';

/** Sends each fired alert through the Resend API. A free Render service allows HTTPS, not SMTP. */
export function createResendAlertNotifier(
  { apiKey, from, to, opsUrl }: { apiKey: string; from: string; to: string; opsUrl: string | null },
  send: typeof fetch = fetch,
): AlertNotifier {
  return async (alert: AlertRecord) => {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], ...alertMessage(alert, opsUrl) }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(`Email provider returned HTTP ${String(response.status)}.`);
    }
  };
}

export interface AlertEmailSettings {
  ALERT_EMAIL_TO?: string | undefined;
  RESEND_API_KEY?: string | undefined;
  PASSWORD_RESET_FROM?: string | undefined;
  GMAIL_USER?: string | undefined;
  GMAIL_APP_PASSWORD?: string | undefined;
  PASSWORD_RESET_PUBLIC_ORIGIN?: string | undefined;
}

/** Resend first, then Gmail, else no email (docs/contract/ops.md, section 7). */
export function alertNotifierFrom(
  settings: AlertEmailSettings,
  send: typeof fetch = fetch,
): AlertNotifier | null {
  const to = settings.ALERT_EMAIL_TO;
  if (to === undefined) return null;
  const origin = settings.PASSWORD_RESET_PUBLIC_ORIGIN;
  const opsUrl = origin === undefined ? null : new URL('/ops', origin).toString();
  if (settings.RESEND_API_KEY !== undefined) {
    const from = settings.PASSWORD_RESET_FROM ?? RESEND_TEST_SENDER;
    return createResendAlertNotifier({ apiKey: settings.RESEND_API_KEY, from, to, opsUrl }, send);
  }
  if (settings.GMAIL_USER !== undefined && settings.GMAIL_APP_PASSWORD !== undefined) {
    return createGmailAlertNotifier({
      user: settings.GMAIL_USER,
      appPassword: settings.GMAIL_APP_PASSWORD,
      to,
      opsUrl,
    });
  }
  return null;
}

export function alertMessage(
  alert: AlertRecord,
  opsUrl: string | null,
): { subject: string; text: string } {
  return {
    subject: `[AI Travel Planner] Alert ${alert.rule} fired`,
    text: [
      `Alert ${alert.rule} fired at ${alert.firedAt}.`,
      alert.message,
      `Observed share of good requests: ${(alert.observed * 100).toFixed(0)}% of ${String(alert.windowRuns)} requests. Target: ${(alert.threshold * 100).toFixed(0)}%.`,
      `Alert id: ${alert.id}`,
      ...(opsUrl === null ? [] : [`Dashboard: ${opsUrl}`]),
    ].join('\n'),
  };
}
