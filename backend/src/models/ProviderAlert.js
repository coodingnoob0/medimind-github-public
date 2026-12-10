import mongoose from 'mongoose';

// A triggered provider alert. Shown in-app until acknowledged; while one is
// open for a (rule, patient) pair, the rule doesn't fire again.
const providerAlertSchema = new mongoose.Schema(
  {
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    rule: { type: mongoose.Schema.Types.ObjectId, ref: 'AlertRule', required: true },
    summary: { type: String, required: true },
    triggeredAt: { type: Date, default: Date.now },
    // true until acknowledged; indexed (partial indexes can't use $exists: false)
    open: { type: Boolean, default: true },
    acknowledgedAt: Date,
  },
  { timestamps: true },
);

providerAlertSchema.index(
  { rule: 1, patient: 1 },
  { unique: true, partialFilterExpression: { open: true } },
);
providerAlertSchema.index({ provider: 1, open: 1, triggeredAt: -1 });

export const ProviderAlert = mongoose.model('ProviderAlert', providerAlertSchema);
