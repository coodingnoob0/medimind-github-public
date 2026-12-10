import mongoose from 'mongoose';

// What changed in a patient's record, by whom. Together with AccessLog
// (who viewed) and MessageLog (what was sent) this makes the patient's
// activity trail. actor is null for things the system did on its own
// (a dose marked missed, a reminder that couldn't be delivered).
export const AUDIT_CATEGORIES = ['doses', 'medications', 'sharing', 'account'];

const auditEventSchema = new mongoose.Schema({
  patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // self | caretaker | provider | system
  actorRelation: { type: String, required: true },
  category: { type: String, enum: AUDIT_CATEGORIES, required: true },
  action: { type: String, required: true }, // e.g. dose.confirmed, medication.updated
  summary: { type: String, required: true },
  // Channel for dose actions (sms / voice / web), changed fields, etc.
  details: mongoose.Schema.Types.Mixed,
  at: { type: Date, default: Date.now },
});

auditEventSchema.index({ patient: 1, at: -1 });
auditEventSchema.index({ patient: 1, category: 1, at: -1 });

export const AuditEvent = mongoose.model('AuditEvent', auditEventSchema);
