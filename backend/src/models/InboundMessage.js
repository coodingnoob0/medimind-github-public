import mongoose from 'mongoose';

// Every text received on the Twilio number, and what MediMind made of it.
// Shown in the patient's activity trail; also the basis for rate limits and
// the once-a-day reply to unknown numbers. Kept 90 days.
const inboundMessageSchema = new mongoose.Schema({
  from: { type: String, required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  body: String,
  // taken, snooze, some, not_taken, numbers, undo, ack, unknown, keyword
  intent: String,
  prompt: { type: mongoose.Schema.Types.ObjectId, ref: 'Prompt' },
  // What happened: recorded, asked, undone, acknowledged, nothing_waiting,
  // not_understood, unknown_number, unknown_number_silent, rate_limited, ...
  outcome: { type: String, required: true },
  // The patient whose doses it changed (for their activity trail).
  patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  change: { type: mongoose.Schema.Types.ObjectId, ref: 'DoseChange' },
  reply: String,
  receivedAt: { type: Date, default: Date.now },
});

inboundMessageSchema.index({ from: 1, receivedAt: -1 });
inboundMessageSchema.index({ patient: 1, receivedAt: -1 });
inboundMessageSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export const InboundMessage = mongoose.model('InboundMessage', inboundMessageSchema);
