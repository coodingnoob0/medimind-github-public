import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

// Outgoing email: Resend over SMTP (smtp.resend.com, implicit TLS on 465,
// username "resend", password = the API key), or a generic SMTP_URL.
//
// Mail to reserved, never-deliverable names (.test, .example, .invalid,
// .localhost, .local, example.com/net/org) is never sent: test and demo
// accounts use them, and sending would only bounce and hurt the domain's
// sender reputation. Those messages, and everything when no transport is
// configured (dev without a key), are kept in the admin-only dev outbox.

let transport;
function getTransport() {
  transport ??= env.mail.resendApiKey
    ? nodemailer.createTransport({
        host: 'smtp.resend.com',
        port: 465,
        secure: true,
        auth: { user: 'resend', pass: env.mail.resendApiKey },
      })
    : nodemailer.createTransport(env.mail.smtpUrl);
  return transport;
}

const RESERVED = /@(?:[^@\s]+\.)?(?:test|example|invalid|localhost|local)$|@example\.(?:com|net|org)$/i;

// 'send' or 'capture' for one recipient.
export function routeFor(to, driver = env.mail.driver) {
  if (driver === 'capture' || RESERVED.test(String(to).trim())) return 'capture';
  return 'send';
}

const captured = [];
const MAX_CAPTURED = 200;
export const capturedMail = () => captured;

export const sentMailForTests = [];

// Callers treat email as best-effort and never depend on it succeeding;
// failures are logged with Resend's error.
export async function sendMail({ to, subject, text }) {
  if (env.isTest) {
    sentMailForTests.push({ to, subject, text });
    return { captured: true };
  }
  if (routeFor(to) === 'capture') {
    captured.unshift({ to, subject, text, at: new Date().toISOString() });
    if (captured.length > MAX_CAPTURED) captured.length = MAX_CAPTURED;
    logger.info(`[mail kept in dev outbox] to ${to}: ${subject}`);
    return { captured: true };
  }
  try {
    const info = await getTransport().sendMail({ from: env.mail.from, to, subject, text });
    logger.info('Email sent', { to, subject, id: info.messageId });
    return { sent: true, id: info.messageId };
  } catch (err) {
    logger.error('Email send failed', { to, subject, error: err.message, code: err.responseCode });
    return { sent: false, error: err.message };
  }
}

// Checks the SMTP login (used at startup so a bad key shows up in the log
// immediately, not on the first invite).
export async function verifyMailTransport() {
  if (env.isTest || env.mail.driver === 'capture') return null;
  try {
    await getTransport().verify();
    logger.info(`Email ready (${env.mail.driver}, from ${env.mail.from})`);
    return true;
  } catch (err) {
    logger.error('Email transport check failed: check RESEND_API_KEY', { error: err.message });
    return false;
  }
}
