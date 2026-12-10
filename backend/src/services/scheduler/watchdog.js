import { CaretakerAlert, DoseOccurrence, MessageLog } from '../../models/index.js';
import { raiseOpsAlert } from '../ops.js';
import { env } from '../../config/env.js';

async function checkPublicHealth(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'medimind-watchdog' } });
    return res.ok ? null : `HTTP ${res.status}`;
  } catch (err) {
    return err.name === 'TimeoutError' ? 'timed out after 10 s' : err.message;
  }
}

// Checks the pipeline is actually moving. Alerts the dev team only.
export async function runWatchdog(now = new Date()) {
  const min = (m) => new Date(now.getTime() - m * 60 * 1000);
  const problems = [];

  // Doses due 3-60 minutes ago that the engine never touched. A reminder
  // deliberately held while the patient answers questions by text has its
  // nextActionAt in the future, so it isn't counted.
  const unattempted = await DoseOccurrence.countDocuments({
    state: 'scheduled',
    scheduledTime: { $gte: min(60), $lte: min(3) },
    $or: [{ nextActionAt: null }, { nextActionAt: { $lte: min(3) } }],
  });
  if (unattempted) problems.push(['engine_stalled', `${unattempted} dose(s) are past due with no reminder attempted`]);

  // Engine steps overdue by more than 5 minutes.
  const overdue = await DoseOccurrence.countDocuments({ nextActionAt: { $lte: min(5) } });
  if (overdue) problems.push(['engine_backlog', `${overdue} dose step(s) are more than 5 minutes overdue`]);
  const alertsOverdue = await CaretakerAlert.countDocuments({ status: 'open', nextActionAt: { $lte: min(5) } });
  if (alertsOverdue) problems.push(['alerts_backlog', `${alertsOverdue} caretaker alert step(s) are more than 5 minutes overdue`]);

  // Messages that should have been sent by now.
  const stuckQueued = await MessageLog.countDocuments({ status: 'queued', nextAttemptAt: { $lte: min(5) } });
  if (stuckQueued) problems.push(['outbox_stalled', `${stuckQueued} message(s) queued for over 5 minutes`]);

  // Crashed mid-send: we can't know if Twilio accepted it, so don't resend
  // automatically (could double-text); flag it for a human.
  const stuckSending = await MessageLog.find({ status: 'sending', updatedAt: { $lte: min(5) } }).limit(20);
  if (stuckSending.length) {
    await MessageLog.updateMany(
      { _id: { $in: stuckSending.map((m) => m._id) } },
      { $set: { status: 'failed', errorCode: 'STUCK_SENDING' }, $push: { statusHistory: { status: 'failed', errorCode: 'STUCK_SENDING', source: 'watchdog' } } },
    );
    problems.push(['stuck_sending', `${stuckSending.length} message(s) were stuck mid-send and marked failed`]);
  }

  // The public route in: Cloudflare edge -> tunnel -> this process. If it's
  // down, people and Twilio's webhooks can't reach us even though the jobs
  // here keep running.
  if (env.publicHealthcheckUrl) {
    const reason = await checkPublicHealth(env.publicHealthcheckUrl);
    if (reason) problems.push(['tunnel_unreachable', `${env.publicHealthcheckUrl} is not reachable from outside: ${reason}`]);
  }

  for (const [kind, message] of problems) await raiseOpsAlert(kind, message, { at: now.toISOString() });
  return problems;
}
