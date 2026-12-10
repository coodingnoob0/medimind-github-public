import { MessageLog, WebhookEvent } from '../../models/index.js';
import { REACHED_STATUSES, FAILED_STATUSES } from '../../models/MessageLog.js';
import { raiseOpsAlert } from '../ops.js';
import { logger } from '../../utils/logger.js';

// Everything that arrives from Twilio: delivery status callbacks here;
// SMS replies and keypresses on calls in services/replies.js.

// Returns false if this event was already processed (Twilio redelivers).
export async function firstDelivery(dedupKey, sid, kind) {
  try {
    await WebhookEvent.create({ dedupKey, sid, kind });
    return true;
  } catch (err) {
    if (err.code === 11000) return false;
    throw err;
  }
}

// Status updates can arrive out of order; never move backwards.
const RANK = {
  queued: 0, sending: 1, sent: 2, ringing: 3, 'in-progress': 4,
  delivered: 5, completed: 5, 'no-answer': 5, busy: 5,
  undelivered: 6, failed: 6, canceled: 6,
};
const TWILIO_TO_OURS = { accepted: 'sent', scheduled: 'sent', read: 'delivered', initiated: 'sent' };

export async function applyStatusUpdate({ sid, status: rawStatus, errorCode, source = 'callback' }) {
  const status = TWILIO_TO_OURS[rawStatus] || rawStatus;
  if (!(status in RANK)) return;
  const log = await MessageLog.findOne({ twilioSid: sid });
  if (!log) {
    logger.warn('Status update for unknown SID', { sid, status });
    return;
  }
  const history = { status, errorCode, source };
  if ((RANK[status] ?? 0) <= (RANK[log.status] ?? 0) && !FAILED_STATUSES.includes(status)) {
    await MessageLog.updateOne({ _id: log._id }, { $push: { statusHistory: history } });
    return;
  }
  await MessageLog.updateOne(
    { _id: log._id },
    { $set: { status, ...(errorCode ? { errorCode } : {}) }, $push: { statusHistory: history } },
  );
  if (FAILED_STATUSES.includes(status) && log.kind === 'escalation') {
    await raiseOpsAlert(
      'escalation_undelivered',
      `Escalation ${log.channel} to ${log.to} was ${status} (code ${errorCode || 'n/a'})`,
      { log: log.id, occurrence: log.occurrence?.toString(), errorCode },
      `escalation_undelivered:${errorCode || status}`,
    );
  }
}

// Texts and keypresses are handled in services/replies.js.
export { handleInboundSms, handleGather, callAnswered } from '../replies.js';
export { REACHED_STATUSES };
