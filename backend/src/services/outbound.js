import { MessageLog } from '../models/index.js';
import { logger } from '../utils/logger.js';

// Queue an outbound SMS/call. The sender worker picks it up. A duplicate key
// error means this exact send was already queued (e.g. a job ran twice), so
// it's reported as a no-op rather than an error.
export async function queueMessage(fields) {
  try {
    const log = await MessageLog.create({ ...fields, status: 'queued', statusHistory: [{ status: 'queued', source: 'worker' }] });
    return { log, duplicate: false };
  } catch (err) {
    if (err.code === 11000) {
      logger.debug('Duplicate send blocked by unique index', { tier: fields.tier, occurrence: fields.occurrence?.toString() });
      return { log: null, duplicate: true };
    }
    throw err;
  }
}
