import twilio from 'twilio';
import bcrypt from 'bcrypt';
import { env } from '../../config/env.js';
import { DevVerification } from '../../models/index.js';
import { randomCode } from '../../utils/crypto.js';
import { logger } from '../../utils/logger.js';
import { sendMail } from '../mailer.js';
import { recordConsoleMessage } from '../messaging/console.js';

// One primitive for account and per-channel verification: send a code to
// an email or phone, then check it.
//
// - Phones: Twilio Verify (SMS or call) in real deployments.
// - Email: a code MediMind issues itself and sends through Resend, like the
//   rest of its mail. Twilio Verify can only email through a SendGrid
//   integration; the team chose to keep one email provider (December 2026).
// - Local dev without Twilio: MediMind issues every code; phone codes show
//   in the dev outbox.

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const isEmail = (value) => String(value).includes('@');

let client;
const twilioClient = () => (client ??= twilio(env.twilio.accountSid, env.twilio.authToken));

// Codes MediMind issues itself: hashed, one live code per address, 10
// minutes, at most 5 wrong tries.
const appCodes = {
  async issue(value) {
    const code = env.isTest ? '123456' : randomCode();
    await DevVerification.deleteMany({ to: value });
    await DevVerification.create({ to: value, codeHash: await bcrypt.hash(code, 8) });
    return code;
  },
  async check({ value, code }) {
    const pending = await DevVerification.findOne({ to: value }).sort({ createdAt: -1 });
    if (!pending || pending.attempts >= MAX_ATTEMPTS) return false;
    if (Date.now() - pending.createdAt.getTime() > CODE_TTL_MS) return false;
    const ok = await bcrypt.compare(String(code), pending.codeHash);
    if (ok) await DevVerification.deleteMany({ to: value });
    else await DevVerification.updateOne({ _id: pending._id }, { $inc: { attempts: 1 } });
    return ok;
  },
};

async function emailCode(value) {
  const code = await appCodes.issue(value);
  await sendMail({
    to: value,
    subject: 'Your MediMind verification code',
    text: `Your MediMind verification code is ${code}. It expires in 10 minutes. If you didn't ask for it, you can ignore this email.`,
  });
  return code;
}

const twilioDriver = {
  async send({ kind, value, via }) {
    if (kind === 'email') {
      await emailCode(value);
      return;
    }
    await twilioClient().verify.v2.services(env.twilio.verifyServiceSid).verifications.create({
      to: value,
      channel: via === 'call' ? 'call' : 'sms',
    });
  },
  async check({ value, code }) {
    if (isEmail(value)) return appCodes.check({ value, code });
    const result = await twilioClient()
      .verify.v2.services(env.twilio.verifyServiceSid)
      .verificationChecks.create({ to: value, code });
    return result.status === 'approved';
  },
};

const consoleDriver = {
  async send({ kind, value, via }) {
    const code = kind === 'email' ? await emailCode(value) : await appCodes.issue(value);
    logger.info(`[dev verify] code for ${value}: ${code}`);
    if (kind === 'email') return;
    recordConsoleMessage({
      channel: via === 'call' ? 'voice' : 'sms',
      to: value,
      body: `MediMind verification code: ${code}`,
    });
  },
  check: (args) => appCodes.check(args),
};

export const drivers = { twilio: twilioDriver, console: consoleDriver };
export const verify = env.verifyDriver === 'twilio' ? twilioDriver : consoleDriver;
