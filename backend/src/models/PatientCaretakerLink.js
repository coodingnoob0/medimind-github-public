import mongoose from 'mongoose';

export const MAX_CARETAKERS = 3;
export const MAX_PRIMARY_CARETAKERS = 2;

// A link only grants access once status is 'approved'. Either side can
// initiate; the other side must consent. The patient always controls
// accessLevel and isPrimary. Caps are enforced in the link service inside
// a transaction, not here.
const patientCaretakerLinkSchema = new mongoose.Schema(
  {
    // Null while a caretaker-initiated request targets a contact that doesn't
    // match a verified account yet.
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Null while a patient-initiated invite targets someone with no account.
    caretaker: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    inviteContact: {
      kind: { type: String, enum: ['email', 'phone', 'profile'] },
      value: String,
    },
    initiatedBy: { type: String, enum: ['patient', 'caretaker'], required: true },
    status: {
      type: String,
      enum: ['pending', 'approved', 'declined', 'revoked'],
      default: 'pending',
    },
    accessLevel: { type: String, enum: ['read_only', 'edit'], default: 'read_only' },
    isPrimary: { type: Boolean, default: false },
    relationshipLabel: { type: String, trim: true, maxlength: 40 },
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

// At most one live (pending or approved) link per patient/caretaker pair.
patientCaretakerLinkSchema.index(
  { patient: 1, caretaker: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['pending', 'approved'] }, patient: { $type: 'objectId' }, caretaker: { $type: 'objectId' } },
  },
);
patientCaretakerLinkSchema.index({ caretaker: 1, status: 1 });
patientCaretakerLinkSchema.index({ patient: 1, status: 1 });
patientCaretakerLinkSchema.index({ 'inviteContact.value': 1, status: 1 });
patientCaretakerLinkSchema.index({ inviteTokenHash: 1 }, { sparse: true });

export const PatientCaretakerLink = mongoose.model('PatientCaretakerLink', patientCaretakerLinkSchema);
