import { OpsAlert } from '../models/index.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { sendMail } from './mailer.js';

const EMAIL_COOLDOWN_MS = 30 * 60 * 1000;

// Alerts the internal dev team: pipeline stalls, send failures. Recorded
// every time; emailed at most once per dedupKey per 30 minutes.
export async function raiseOpsAlert(kind, message, context = {}, dedupKey = kind) {
  logger.error(`[ops alert] ${kind}: ${message}`, context);
  const recent = await OpsAlert.exists({
    dedupKey,
    emailedAt: { $gt: new Date(Date.now() - EMAIL_COOLDOWN_MS) },
  });
  const alert = await OpsAlert.create({ kind, message, context, dedupKey });
  if (!recent && env.opsAlertEmail) {
    await sendMail({
      to: env.opsAlertEmail,
      subject: `[MediMind ops] ${kind}`,
      text: `${message}\n\n${JSON.stringify(context, null, 2)}`,
    });
    alert.emailedAt = new Date();
    await alert.save();
  }
}
