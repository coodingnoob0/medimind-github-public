import mongoose from 'mongoose';

// Who viewed or changed a patient's data. Reads are logged too.
const accessLogSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  relation: { type: String, enum: ['self', 'caretaker', 'provider'], required: true },
  method: String,
  path: String,
  at: { type: Date, default: Date.now },
});

accessLogSchema.index({ patient: 1, at: -1 });

export const AccessLog = mongoose.model('AccessLog', accessLogSchema);
