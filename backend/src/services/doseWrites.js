import { DoseOccurrence } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';

// Conditional writes for DoseOccurrence. Replies, keypresses, the app and
// the engine can all touch the same dose at the same moment; every write
// only applies if the dose still has the version it was read with, so none
// can overwrite a newer change (docs/reminder-workflow-spec.md,
// "Concurrency and data integrity").

// Documents written before `version` existed have no field: match those as 0.
export const versionFilter = (v) => (v ? { version: v } : { version: { $in: [0, null] } });

// The fields an answer can change, saved before and after for UNDO.
export const SNAPSHOT_FIELDS = [
  'state', 'late', 'confirmedAt', 'confirmedBy', 'confirmationChannel', 'nextActionAt', 'deadlineAt',
  'snoozeCount', 'snoozedUntil', 'snoozeReminderSent', 'followUpSent', 'patientReport',
];
export const snapshot = (doc) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, doc[f] ?? null]));

// Reads the dose, asks `decide(doc)` for the fields to set (it may throw an
// HttpError to refuse, or return null for "nothing to do"), and writes them
// only if nobody changed the dose in between. On a conflict it re-reads and
// decides again. Returns { before, after, changed }.
export async function changeDose(id, decide, { attempts = 3 } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    const doc = await DoseOccurrence.findById(id);
    if (!doc) throw new HttpError(404, 'Dose not found');
    const set = await decide(doc);
    if (!set) return { before: doc, after: doc, changed: false };
    const after = await DoseOccurrence.findOneAndUpdate(
      { _id: id, ...versionFilter(doc.version) },
      { $set: set, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (after) return { before: doc, after, changed: true };
  }
  throw new HttpError(409, 'This dose was just changed. Please try again.');
}
