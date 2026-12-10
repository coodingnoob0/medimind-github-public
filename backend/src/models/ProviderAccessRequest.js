import mongoose from 'mongoose';
import { applyPersonName } from '../utils/personName.js';

// A request only. No User exists until an admin approves it.
const providerAccessRequestSchema = new mongoose.Schema(
  {
    firstName: { type: String, required: true, trim: true, maxlength: 50 },
    lastName: { type: String, required: true, trim: true, maxlength: 50 },
    name: { type: String, required: true, trim: true }, // derived
    email: { type: String, required: true, lowercase: true, trim: true },
    practice: { type: String, required: true, trim: true },
    professionalId: { type: String, trim: true }, // optional, not auto-validated
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    rejectionReason: { type: String, trim: true, maxlength: 500 },
    // SHA-256 of the random token in the status-check link. The raw token
    // is only ever in the email.
    statusTokenHash: { type: String, required: true, select: false },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: Date,
    createdUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

providerAccessRequestSchema.pre('validate', function derivePersonName() {
  applyPersonName(this);
});

providerAccessRequestSchema.index({ status: 1, createdAt: 1 });
providerAccessRequestSchema.index({ statusTokenHash: 1 }, { unique: true });

export const ProviderAccessRequest = mongoose.model('ProviderAccessRequest', providerAccessRequestSchema);
