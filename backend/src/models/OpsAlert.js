import mongoose from 'mongoose';

// Internal team alerts (pipeline stalls, delivery failures). Never shown to
// patients or caretakers.
const opsAlertSchema = new mongoose.Schema(
  {
    kind: { type: String, required: true },
    message: { type: String, required: true },
    context: mongoose.Schema.Types.Mixed,
    dedupKey: String,
    emailedAt: Date,
  },
  { timestamps: true },
);

opsAlertSchema.index({ dedupKey: 1, createdAt: -1 });
opsAlertSchema.index({ createdAt: -1 });

export const OpsAlert = mongoose.model('OpsAlert', opsAlertSchema);
