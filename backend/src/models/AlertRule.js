import mongoose from 'mongoose';

// A care provider's own alert condition. Separate from the caretaker
// escalation ladder: providers are never part of the real-time chain.
export const RULE_CONDITIONS = ['missed_continuous_hours', 'missed_count_in_days'];

const alertRuleSchema = new mongoose.Schema(
  {
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // null = provider-wide default, applied to every linked patient that has
    // no rule of its own with the same condition type
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    condition: {
      type: { type: String, enum: RULE_CONDITIONS, required: true },
      hours: { type: Number, min: 1, max: 24 * 14 }, // missed_continuous_hours
      count: { type: Number, min: 1, max: 100 }, // missed_count_in_days
      days: { type: Number, min: 1, max: 60 }, // missed_count_in_days
    },
    channels: [{ type: String, enum: ['in_app', 'sms', 'voice'] }],
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

alertRuleSchema.index({ provider: 1, patient: 1 });

export const AlertRule = mongoose.model('AlertRule', alertRuleSchema);
