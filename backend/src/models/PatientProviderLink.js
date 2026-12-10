import mongoose from 'mongoose';

// Providers always initiate; the patient must approve. Unlinking removes
// future edit rights only; medications the provider prescribed stay.
const patientProviderLinkSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    inviteContact: {
      kind: { type: String, enum: ['email', 'phone', 'profile'] },
      value: String,
    },
    initiatedBy: { type: String, enum: ['provider'], default: 'provider' },
    status: {
      type: String,
      enum: ['pending', 'approved', 'declined', 'revoked'],
      default: 'pending',
    },
    // SHA-256 of the token in the emailed/texted invite link.
    inviteTokenHash: { type: String, select: false },
    // The invite link was accepted by an account that doesn't hold the
    // invited email/phone. Nothing is granted until whoever sent the invite
    // confirms it's the right person.
    awaitingConfirmation: { type: Boolean, default: false },
    respondedAt: Date,
    revokedAt: Date,
  },
  { timestamps: true },
);

patientProviderLinkSchema.index(
  { patient: 1, provider: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['pending', 'approved'] }, patient: { $type: 'objectId' } },
  },
);
patientProviderLinkSchema.index({ provider: 1, status: 1 });
patientProviderLinkSchema.index({ patient: 1, status: 1 });
patientProviderLinkSchema.index({ 'inviteContact.value': 1, status: 1 });
patientProviderLinkSchema.index({ inviteTokenHash: 1 }, { sparse: true });

export const PatientProviderLink = mongoose.model('PatientProviderLink', patientProviderLinkSchema);
