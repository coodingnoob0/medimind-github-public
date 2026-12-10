import mongoose from 'mongoose';

// What one answer (a text conversation or a call) changed, dose by dose,
// with the state before and after. UNDO restores `before` for every dose
// still in its `after` state.
const entrySchema = new mongoose.Schema(
  {
    dose: { type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence', required: true },
    action: { type: String, enum: ['confirm', 'skip', 'snooze', 'not_taken'], required: true },
    before: mongoose.Schema.Types.Mixed,
    after: mongoose.Schema.Types.Mixed,
  },
  { _id: false },
);

const doseChangeSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: ['sms', 'voice'], required: true },
    // The phone the answers came from; UNDO applies to the last change
    // made from that phone.
    from: { type: String, required: true },
    entries: [entrySchema],
    // Prompts this change answered (reopened on UNDO) and prompts it
    // created (closed on UNDO).
    answeredPrompts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Prompt' }],
    createdPrompts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Prompt' }],
    undoneAt: Date,
  },
  { timestamps: true },
);

doseChangeSchema.index({ from: 1, createdAt: -1 });
doseChangeSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

export const DoseChange = mongoose.model('DoseChange', doseChangeSchema);
