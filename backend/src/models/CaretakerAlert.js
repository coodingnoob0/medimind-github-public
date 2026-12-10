import mongoose from 'mongoose';

// One caretaker alert thread per patient. Missed doses join the open alert
// instead of each starting their own ladder; an acknowledgement covers the
// misses up to then (docs/reminder-workflow-spec.md, "Caretaker alerts").
export const ALERT_STATUSES = ['open', 'acknowledged', 'resolved', 'exhausted'];

const caretakerAlertSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    doses: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DoseOccurrence' }],
    status: { type: String, enum: ALERT_STATUSES, default: 'open' },
    urgency: { type: String, enum: ['standard', 'critical'], default: 'standard' },
    // Ladder position: steps 0,1 = tier 1 SMS, voice; 2,3 = tier 2 ...
    step: { type: Number, default: 0 },
    nextActionAt: Date,
    lockedUntil: Date,
    notified: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    acknowledgedAt: Date,
    acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: Date,
    // The status before it was resolved, restored if the confirmation is undone.
    resolvedFrom: String,
    version: { type: Number, default: 0 },
  },
  { timestamps: true },
);

// At most one open alert per patient: two groups missed at the same moment
// can't start two ladders.
caretakerAlertSchema.index({ patient: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });
caretakerAlertSchema.index({ patient: 1, createdAt: -1 });
caretakerAlertSchema.index({ nextActionAt: 1 }, { partialFilterExpression: { nextActionAt: { $type: 'date' } } });

export const CaretakerAlert = mongoose.model('CaretakerAlert', caretakerAlertSchema);
