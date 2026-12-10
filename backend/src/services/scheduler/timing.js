// Reminder/escalation timing. Documented in docs/reminder-workflow-spec.md;
// change it there and here together.
import { env } from '../../config/env.js';

const MIN = 60 * 1000 * env.reminderTimeScale;

export const TIMING = {
  standard: { followUpAfter: 20 * MIN, missedAfter: 60 * MIN, afterSnooze: 20 * MIN },
  critical: { followUpAfter: 10 * MIN, missedAfter: 30 * MIN, afterSnooze: 10 * MIN },
};

// Wall-clock minutes (scaled by REMINDER_TIME_SCALE in dev).
export const SNOOZE_MINUTES = 10 * env.reminderTimeScale;
export const MAX_SNOOZES = 2;
// A reply of YES after the deadline still counts (as a late confirmation)
// within this window.
export const LATE_CONFIRM_WINDOW = 12 * 60 * 60 * 1000;
// Escalation: each caretaker tier gets SMS, then voice this long after.
export const ESCALATION_STEP = 15 * MIN;
// In-app "due soon" notice this long before a dose.
export const UPCOMING_NOTICE = 15 * MIN;
// A time set (on add/edit) that passed less than this long ago still gets
// today's dose, reminded right away. Must stay below STALE_AFTER, or the
// engine would treat it as a delivery failure.
export const NEW_DOSE_GRACE = 15 * 60 * 1000;
// How far ahead occurrences are materialized.
export const HORIZON_HOURS = 48;
// If the engine first sees an occurrence this long after its time (e.g. the
// server was down), it doesn't send a stale reminder.
export const STALE_AFTER = 30 * 60 * 1000;

// Not scaled by REMINDER_TIME_SCALE: these are about how people read and
// answer texts, not about the reminder ladder.
const REAL_MIN = 60 * 1000;
// Doses due within this long after a patient's earliest due dose share its
// reminder (unless either is exactTime).
export const GROUP_WINDOW = 30 * REAL_MIN;
// One-medication, list and earlier-dose questions expire after this.
export const QUESTION_TTL = 15 * REAL_MIN;
// UNDO works this long after an answer; caretaker "confirmed now" texts
// wait this long so an undone confirmation is never announced.
export const UNDO_WINDOW = 10 * REAL_MIN;
// A new reminder waits at most this long for open questions to finish.
export const HOLD_MAX = 10 * REAL_MIN;
// After a reply, ask about at most this many earlier unconfirmed groups.
export const LATE_CHECK_GROUPS = 2;
// More doses than this in a group: one numbered list instead of one
// question per medication.
export const LIST_THRESHOLD = 4;
// Inbound texts per number per hour before further ones are ignored.
export const INBOUND_PER_HOUR = 20;
// Unknown numbers get at most one reply in this window.
export const UNKNOWN_REPLY_EVERY = 24 * 60 * REAL_MIN;
