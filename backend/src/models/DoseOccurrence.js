import mongoose from 'mongoose';

// One scheduled dose and its place in the reminder/escalation lifecycle.
// See docs/reminder-workflow-spec.md for the full state machine.
//
// delivery_failed is a system fault, separate from missed: it never counts
// against adherence and never escalates to a caretaker.
export const DOSE_STATES = [
  'scheduled', // created, first reminder not yet sent
  'reminded', // at least one reminder queued, waiting for confirmation
  'snoozed', // patient asked for a delay
  'confirmed', // taken (late = confirmed after the miss deadline)
  'skipped', // patient deliberately skipped
  'missed', // deadline passed with reminders delivered; escalation may run
  'delivery_failed', // reminders never reached the patient
  'cancelled', // medication discontinued or schedule changed
];

export const OPEN_STATES = ['scheduled', 'reminded', 'snoozed'];

const doseOccurrenceSchema = new mongoose.Schema(
  {
    // Deterministic key: `${medicationId}:${localDate}:${localTime}`
    occurrenceId: { type: String, required: true },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    medication: { type: mongoose.Schema.Types.ObjectId, ref: 'Medication', required: true },
    // Doses close together share one reminder (see scheduler/grouping.js).
    // Set when the group's first reminder is due: `${patient}:${date}:${time}`
    // of the group's earliest dose. groupTime is that dose's time; follow-ups
    // count from it.
    groupKey: String,
    groupTime: Date,
    urgency: { type: String, enum: ['standard', 'critical'], default: 'standard' },
    // Copied from the medication: never grouped with doses at other times.
    exactTime: { type: Boolean, default: false },
    localDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    localTime: { type: String, required: true, match: /^\d{2}:\d{2}$/ },
    // UTC instant for querying and sorting. Recomputed from localDate/localTime
    // and the patient's current timezone each time the engine touches it.
    scheduledTime: { type: Date, required: true },
    state: { type: String, enum: DOSE_STATES, default: 'scheduled' },
    // Last moment the dose can still be confirmed (late): 12 h after its
    // time or the next dose of the same medication, whichever is first.
    lateUntil: Date,
    // Incremented on every write. Every change is conditional on the version
    // it was read with, so a reply, the app and the engine can't overwrite
    // each other (services/doseWrites.js).
    version: { type: Number, default: 0 },

    // Engine bookkeeping
    nextActionAt: Date, // null once nothing more will happen
    lockedUntil: Date,
    remindersSent: { type: Number, default: 0 },
    followUpSent: { type: Boolean, default: false },
    snoozeCount: { type: Number, default: 0 },
    snoozedUntil: Date,
    snoozeReminderSent: { type: Boolean, default: true },
    deadlineAt: Date, // becomes missed/delivery_failed after this

    confirmedAt: Date,
    confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    confirmationChannel: { type: String, enum: ['sms', 'voice', 'web'] },
    late: { type: Boolean, default: false },
    missedAt: Date,
    deliveryFailureReason: { type: String, enum: ['no_channel', 'send_failed', 'not_sent'] },
    // The patient said they didn't take a dose that was already missed (or
    // never reached them). The state stays as it was.
    patientReport: { type: String, enum: ['not_taken'] },
    // When the patient was asked about this dose after a later reply.
    lateCheckAskedAt: Date,
    caretakerAlert: { type: mongoose.Schema.Types.ObjectId, ref: 'CaretakerAlert' },

    // Summary of this dose's caretaker alert, kept in step with the
    // CaretakerAlert (which drives the ladder) so dashboards can read it.
    escalation: {
      status: {
        type: String,
        enum: ['none', 'active', 'acknowledged', 'resolved', 'exhausted'],
        default: 'none',
      },
      step: { type: Number, default: 0 },
      acknowledgedAt: Date,
      acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      notified: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    },
  },
  { timestamps: true },
);

doseOccurrenceSchema.index({ occurrenceId: 1 }, { unique: true });
doseOccurrenceSchema.index({ patient: 1, scheduledTime: 1 });
doseOccurrenceSchema.index({ nextActionAt: 1 }, { partialFilterExpression: { nextActionAt: { $type: 'date' } } });
doseOccurrenceSchema.index({ medication: 1, scheduledTime: 1 });
doseOccurrenceSchema.index({ groupKey: 1, state: 1 });
doseOccurrenceSchema.index({ patient: 1, state: 1, scheduledTime: 1 });
doseOccurrenceSchema.index({ state: 1, scheduledTime: 1 });

export const DoseOccurrence = mongoose.model('DoseOccurrence', doseOccurrenceSchema);
