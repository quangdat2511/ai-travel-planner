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
