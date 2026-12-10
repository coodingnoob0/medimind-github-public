import mongoose from 'mongoose';

// Every admin action on an account or the system: who did what to whom.
// The target's identity is copied in, so the entry still reads correctly
// after an account is deleted.
const adminLogSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  action: { type: String, required: true }, // account.disabled, account.deleted, job.run, ...
  target: {
    user: { type: mongoose.Schema.Types.ObjectId },
    name: String,
    email: String,
    profileId: String,
  },
  details: mongoose.Schema.Types.Mixed,
  at: { type: Date, default: Date.now },
});

adminLogSchema.index({ at: -1 });

export const AdminLog = mongoose.model('AdminLog', adminLogSchema);
