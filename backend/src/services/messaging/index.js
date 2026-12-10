import twilio from 'twilio';
import { env } from '../../config/env.js';

// Tests feed status updates explicitly instead of on a timer.
const simulate = (status) => (env.isTest ? undefined : status);
import { logger } from '../../utils/logger.js';
import { randomToken } from '../../utils/crypto.js';
import { recordConsoleMessage } from './console.js';

// Thin transport layer. Callers never use this directly for reminders: they
// queue a MessageLog and the sender worker calls this.

export class SendError extends Error {
  constructor(message, { code, permanent }) {
    super(message);
    this.code = code;
    this.permanent = permanent;
  }
}

// Twilio error codes that won't succeed on retry (bad/unreachable numbers,
// opted out, not SMS-capable, geo permission).
const PERMANENT_CODES = new Set(['21211', '21214', '21217', '21401', '21407', '21408', '21610', '21612', '21614', '13224', '13227']);

let client;
const twilioClient = () => (client ??= twilio(env.twilio.accountSid, env.twilio.authToken));

const callbackUrl = (path) => `${env.publicBaseUrl}/api/webhooks/twilio${path}`;

const twilioDriver = {
  name: 'twilio',
  async sendSms({ to, body }) {
    try {
      const msg = await twilioClient().messages.create({
        to,
        from: env.twilio.fromNumber,
        body,
        statusCallback: callbackUrl('/sms/status'),
      });
      return { sid: msg.sid, status: msg.status };
    } catch (err) {
      throw toSendError(err);
    }
  },
  async placeCall({ to, logId }) {
    try {
      const call = await twilioClient().calls.create({
        to,
        from: env.twilio.fromNumber,
        url: callbackUrl(`/voice/answer?log=${logId}`),
        statusCallback: callbackUrl(`/voice/status?log=${logId}`),
        statusCallbackEvent: ['answered', 'completed'],
      });
      return { sid: call.sid, status: call.status };
    } catch (err) {
      throw toSendError(err);
    }
  },
};

function toSendError(err) {
  const code = err.code ? String(err.code) : undefined;
  const permanent = code ? PERMANENT_CODES.has(code) : false;
  // 4xx other than 429 without a known code is also not worth retrying.
  const status = err.status || 0;
  const clientError = status >= 400 && status < 500 && status !== 429;
  return new SendError(err.message, { code, permanent: permanent || (clientError && !code) });
}

// Console driver: records the message and reports it as delivered through
// the same status-update path Twilio callbacks use.
const consoleDriver = {
  name: 'console',
  async sendSms({ to, body, logId }) {
    const sid = `SMconsole${randomToken(12)}`;
    recordConsoleMessage({ channel: 'sms', to, body, sid, logId });
    logger.info(`[console sms] to ${to}: ${body}`);
    return { sid, status: 'sent', simulateStatus: simulate('delivered') };
  },
  async placeCall({ to, body, logId }) {
    const sid = `CAconsole${randomToken(12)}`;
    recordConsoleMessage({ channel: 'voice', to, body, sid, logId });
    logger.info(`[console call] to ${to}: ${body}`);
    return { sid, status: 'queued', simulateStatus: simulate('completed') };
  },
};

export const messaging = env.messagingDriver === 'twilio' ? twilioDriver : consoleDriver;
