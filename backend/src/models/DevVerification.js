import mongoose from 'mongoose';

// Verification codes MediMind issues itself (services/verify): email codes
// everywhere, and phone codes too in local dev without Twilio Verify.
const devVerificationSchema = new mongoose.Schema({
  to: { type: String, required: true },
  codeHash: { type: String, required: true },
  attempts: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
});

devVerificationSchema.index({ to: 1 });
devVerificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 10 * 60 });

export const DevVerification = mongoose.model('DevVerification', devVerificationSchema);
