import mongoose from 'mongoose';

// A question MediMind asked someone by text. A reply answers the most
// recent open prompt of its vocabulary sent to that phone
// (docs/reminder-workflow-spec.md, "Which question a reply answers").
//
//   vocabulary 'dose':  the person's own doses (1 / 2 / 3, YES / NO)
//     group       a reminder for a group of doses ("1 took all, 2 snooze, 3 some")
//     item        "Did you take X? 1 = yes, 2 = no", one dose at a time
//     list        "Which did you take? Reply with the numbers"
//     late_check  an earlier dose still unconfirmed, asked after a reply
//   vocabulary 'alert': a caretaker alert, answered with OK
export const PROMPT_KINDS = ['group', 'item', 'list', 'late_check', 'alert'];

const promptSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    to: { type: String, required: true },
    vocabulary: { type: String, enum: ['dose', 'alert'], required: true },
    kind: { type: String, enum: PROMPT_KINDS, required: true },
    // The patient the question is about (the person themselves for dose
    // prompts, the cared-for patient for alerts).
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Doses the question covers. For item prompts, doses[0] is the one
    // being asked about now and `queue` holds the ones still to ask.
    doses: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' }],
    queue: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' }],
    groupKey: String,
    // Earlier groups still to ask about after this one (late checks).
    laterGroups: [[{ type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' }]],
    // Part of the questions about earlier doses: when it's done, ask only
    // about laterGroups, never look for more.
    lateChain: { type: Boolean, default: false },
    caretakerAlert: { type: mongoose.Schema.Types.ObjectId, ref: 'CaretakerAlert' },
    // The change record the answers to this conversation are added to.
    change: { type: mongoose.Schema.Types.ObjectId, ref: 'DoseChange' },
    // The text that carried the question; absent when it went out as the
    // immediate reply to an incoming text.
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'MessageLog' },
    text: String,
    expiresAt: { type: Date, required: true },
    answeredAt: Date,
    closedAt: Date,
  },
  { timestamps: true },
);

promptSchema.index({ to: 1, vocabulary: 1, createdAt: -1 });
promptSchema.index({ user: 1, kind: 1, createdAt: -1 });
promptSchema.index({ message: 1 }, { unique: true, partialFilterExpression: { message: { $type: 'objectId' } } });
promptSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

export const Prompt = mongoose.model('Prompt', promptSchema);
