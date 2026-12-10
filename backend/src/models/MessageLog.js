import mongoose from 'mongoose';

// Every outbound SMS/voice send. Written as 'queued' first; the sender
// worker sends it. Unique indexes block duplicate job executions before
// they reach Twilio:
//   dose messages:  (occurrence, tier, channel, to). The destination number
//                   is in the key because one tier can notify both primary
//                   caretakers, and a patient can have two verified phones.
//                   A verified number belongs to exactly one account.
//   everything else (provider alerts, refills, invites, ops): dedupKey
const statusEntrySchema = new mongoose.Schema(
  {
    status: String,
    at: { type: Date, default: Date.now },
    errorCode: String,
    source: { type: String, enum: ['worker', 'callback', 'watchdog', 'simulator'] },
  },
  { _id: false },
);

// Counted as reaching the person at the deadline. `sent` with no final
// report and an unanswered call are "unknown", treated as reached (see
// docs/reminder-workflow-spec.md, "Reached, unknown, not reached").
export const REACHED_STATUSES = ['sent', 'delivered', 'in-progress', 'completed', 'no-answer', 'busy'];
export const FAILED_STATUSES = ['failed', 'undelivered', 'canceled'];

const messageLogSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ['reminder', 'escalation', 'escalation_update', 'provider_alert', 'refill', 'invite'],
      required: true,
    },
    // The patient this message is about (for their activity log), whoever
    // it was sent to. Absent on invites and ops messages.
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    occurrence: { type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' },
    providerAlert: { type: mongoose.Schema.Types.ObjectId, ref: 'ProviderAlert' },
    caretakerAlert: { type: mongoose.Schema.Types.ObjectId, ref: 'CaretakerAlert' },
    // The doses a reminder covers (its group), so a call's menu and the
    // deadline check don't depend on which dose the message is logged on.
    doses: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' }],
    // reminder_1, reminder_2, snooze_1, escalation_1..n, ...
    tier: { type: String, required: true },
    dedupKey: String,
    channel: { type: String, enum: ['sms', 'voice'], required: true },
    recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    to: { type: String, required: true },
    body: String, // SMS text, or the spoken text for a call
    // What a keypress on a voice call means
    gather: { type: String, enum: ['none', 'dose_confirm', 'escalation_ack', 'alert_ack'], default: 'none' },
    status: {
      type: String,
      enum: [
        'queued', 'sending', 'sent', 'delivered', 'failed', 'undelivered',
        // voice call outcomes
        'ringing', 'in-progress', 'completed', 'busy', 'no-answer', 'canceled',
      ],
      default: 'queued',
    },
    attempts: { type: Number, default: 0 },
    // Looked up per document (not a captured Date.now reference).
    nextAttemptAt: { type: Date, default: () => new Date() },
    twilioSid: String,
    errorCode: String, // Twilio's code, e.g. 21211 (invalid number) vs 30003 (unreachable)
    errorMessage: String,
    statusHistory: [statusEntrySchema],
    // Calls: where the person is in the keypad menu, and when they first
    // pressed a key (proof the call reached a person).
    call: {
      step: { type: String, enum: ['intro', 'menu', 'item', 'done'] },
      queue: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' }],
      change: { type: mongoose.Schema.Types.ObjectId, ref: 'DoseChange' },
      // Questions asked so far on this call (part of each gather's dedup key).
      n: { type: Number, default: 0 },
    },
    keypressAt: Date,
  },
  { timestamps: true },
);

messageLogSchema.index(
  { occurrence: 1, tier: 1, channel: 1, to: 1 },
  { unique: true, partialFilterExpression: { occurrence: { $type: 'objectId' } } },
);
messageLogSchema.index({ dedupKey: 1 }, { unique: true, partialFilterExpression: { dedupKey: { $type: 'string' } } });
messageLogSchema.index({ status: 1, nextAttemptAt: 1 });
messageLogSchema.index({ twilioSid: 1 }, { partialFilterExpression: { twilioSid: { $type: 'string' } } });
messageLogSchema.index({ to: 1, createdAt: -1 });
messageLogSchema.index({ patient: 1, createdAt: -1 });
messageLogSchema.index({ occurrence: 1, createdAt: 1 });
messageLogSchema.index({ doses: 1 });

export const MessageLog = mongoose.model('MessageLog', messageLogSchema);
