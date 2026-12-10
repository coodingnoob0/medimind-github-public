import { MessageLog } from '../../models/index.js';
import { messaging, SendError } from '../messaging/index.js';
import { applyStatusUpdate } from './inbound.js';
import { raiseOpsAlert } from '../ops.js';
import { logger } from '../../utils/logger.js';

// Sends queued MessageLogs. Scheduling code only ever writes 'queued'
// records; this worker is the only thing that talks to Twilio. Transient
// failures are retried with capped exponential backoff.

export const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 30 * 1000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const BATCH = 50;

export const backoffMs = (attempts) => Math.min(BASE_BACKOFF_MS * 2 ** (attempts - 1), MAX_BACKOFF_MS);

export async function processOutbox(now = new Date()) {
  let sent = 0;
  for (let i = 0; i < BATCH; i += 1) {
    const log = await MessageLog.findOneAndUpdate(
      { status: 'queued', nextAttemptAt: { $lte: now } },
      {
        $set: { status: 'sending' },
        $inc: { attempts: 1 },
        $push: { statusHistory: { status: 'sending', source: 'worker' } },
      },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
    );
    if (!log) break;
    await sendOne(log, now);
    sent += 1;
  }
  return sent;
}

async function sendOne(log, now) {
  try {
    const result =
      log.channel === 'sms'
        ? await messaging.sendSms({ to: log.to, body: log.body, logId: log.id })
        : await messaging.placeCall({ to: log.to, body: log.body, logId: log.id });
    await MessageLog.updateOne(
      { _id: log._id, status: 'sending' },
      {
        $set: { status: 'sent', twilioSid: result.sid },
        $push: { statusHistory: { status: 'sent', source: 'worker' } },
      },
    );
    if (result.simulateStatus) {
      // Console driver: feed a fake delivery report through the same path
      // a Twilio status callback takes.
      setTimeout(() => {
        applyStatusUpdate({ sid: result.sid, status: result.simulateStatus, source: 'simulator' }).catch((err) =>
          logger.error('Simulated status update failed', { error: err.message }),
        );
      }, 500);
    }
  } catch (err) {
    const permanent = err instanceof SendError ? err.permanent : false;
    const giveUp = permanent || log.attempts >= MAX_ATTEMPTS;
    const code = err.code ? String(err.code) : undefined;
    await MessageLog.updateOne(
      { _id: log._id },
      {
        $set: {
          status: giveUp ? 'failed' : 'queued',
          errorCode: code,
          errorMessage: err.message,
          nextAttemptAt: giveUp ? log.nextAttemptAt : new Date(now.getTime() + backoffMs(log.attempts)),
        },
        $push: { statusHistory: { status: giveUp ? 'failed' : 'retry', errorCode: code, source: 'worker' } },
      },
    );
    logger.warn('Send attempt failed', { log: log.id, attempts: log.attempts, code, permanent, error: err.message });
    if (giveUp && ['reminder', 'escalation'].includes(log.kind)) {
      await raiseOpsAlert(
        'send_failed',
        `${log.kind} ${log.channel} to ${log.to} failed after ${log.attempts} attempt(s): ${err.message}`,
        { log: log.id, code, occurrence: log.occurrence?.toString() },
        `send_failed:${code || 'unknown'}`,
      );
    }
  }
}
