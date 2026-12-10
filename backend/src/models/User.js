import mongoose from 'mongoose';
import { IANAZone } from 'luxon';
import { generateProfileId, PROFILE_ID_PATTERN } from '../utils/profileId.js';
import { applyPersonName } from '../utils/personName.js';

// One document per real person. Roles are NOT an enum here: patient and
// caretaker access come from PatientCaretakerLink / PatientProviderLink.
// A provider is a User that has a providerProfile, and only the admin
// approval flow ever sets it.

const channelSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['email', 'phone'], required: true },
    // email lowercase, phone in E.164 (+16045551234)
    value: { type: String, required: true, trim: true },
    verificationStatus: {
      type: String,
      enum: ['unverified', 'verified'],
      default: 'unverified',
    },
    verifiedAt: Date,
    // Opt-ins. They mean nothing while unverified: senders must check
    // verificationStatus too (see utils/channels.js).
    useForReminders: { type: Boolean, default: true },
    useForEscalationSms: { type: Boolean, default: true },
    useForEscalationVoice: { type: Boolean, default: false },
  },
  { _id: true },
);

const userSchema = new mongoose.Schema(
  {
    // Random, unique, never changes. See utils/profileId.js.
    // Immutable once set; accounts created before Profile IDs get one on
    // their next save (see backfillProfiles).
    profileId: {
      type: String,
      match: PROFILE_ID_PATTERN,
      immutable() {
        return Boolean(this.profileId);
      },
    },
    firstName: { type: String, required: true, trim: true, maxlength: 50 },
    lastName: { type: String, required: true, trim: true, maxlength: 50 },
    // Derived from firstName + lastName (see utils/personName.js).
    name: { type: String, required: true, trim: true },
    // Optional. Date only ("1948-03-17"), no time or zone, so it can't shift.
    dateOfBirth: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    email: { type: String, required: true, lowercase: true, trim: true },
    passwordHash: { type: String, select: false },
    timezone: {
      type: String,
      required: true,
      validate: {
        validator: (tz) => IANAZone.isValidZone(tz),
        message: 'timezone must be a valid IANA zone, e.g. America/Vancouver',
      },
    },
    channels: [channelSchema],
    // Interpreted in this user's own timezone. A missed-dose escalation
    // overrides quiet hours.
    quietHours: {
      start: { type: String, match: /^\d{2}:\d{2}$/ },
      end: { type: String, match: /^\d{2}:\d{2}$/ },
    },
    // Which home screens a self-signed-up account starts with. This is not
    // an access-control role: access to a patient's data always comes from
    // links. An account can hold both.
    accountTypes: [{ type: String, enum: ['patient', 'caretaker'] }],
    // Patient reminder channels: first reminder, and the follow-up if the
    // first goes unanswered.
    reminderPreferences: {
      first: { type: String, enum: ['sms', 'voice'], default: 'sms' },
      followUp: { type: String, enum: ['sms', 'voice'], default: 'voice' },
    },
    accountStatus: {
      type: String,
      enum: ['pending_verification', 'active', 'disabled'],
      default: 'pending_verification',
    },
    // Present only on care provider accounts created by admin approval.
    providerProfile: {
      practice: String,
      professionalId: String,
      accessRequest: { type: mongoose.Schema.Types.ObjectId, ref: 'ProviderAccessRequest' },
    },
    isAdmin: { type: Boolean, default: false },
    // One-time link for provider account setup (hash only).
    setupTokenHash: { type: String, select: false },
    setupTokenExpires: Date,
    // Two-step login, optional for everyone (services/mfa.js). method null
    // means off. totpSecret is the authenticator-app key, encrypted
    // (utils/secretBox.js); totpPending is one being set up. Recovery codes
    // are stored as SHA-256 hashes and each works once.
    mfa: {
      method: { type: String, enum: ['totp', 'sms', 'email', null], default: null },
      totpSecret: String,
      totpPending: String,
      totpLastStep: Number,
      recoveryCodes: [String],
      failures: { type: Number, default: 0 },
      lockedUntil: Date,
      enabledAt: Date,
    },
    // One-time "forgot password" link (hash only), valid for an hour.
    passwordResetHash: { type: String, select: false },
    passwordResetExpires: Date,
    // Incremented inside every link-cap transaction so two concurrent
    // approvals for the same patient conflict instead of both passing.
    linksRevision: { type: Number, default: 0 },
    // Bumped on logout-everywhere / password change to kill refresh tokens.
    tokenVersion: { type: Number, default: 0 },
    // Shown to admins on the accounts page.
    lastLoginAt: Date,
  },
  { timestamps: true },
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ profileId: 1 }, { unique: true });

userSchema.pre('validate', async function assignIdentity() {
  applyPersonName(this);
  if (!this.profileId) {
    // Collisions are ~1 in 10^11 per pair; checking first makes a retry
    // unnecessary in practice, and the unique index is the real guarantee.
    let candidate = generateProfileId();
    while (await this.constructor.exists({ profileId: candidate })) candidate = generateProfileId();
    this.profileId = candidate;
  }
});
userSchema.index({ 'channels.kind': 1, 'channels.value': 1 });

userSchema.index({ setupTokenHash: 1 }, { sparse: true });
userSchema.index({ passwordResetHash: 1 }, { sparse: true });

userSchema.virtual('isProvider').get(function isProvider() {
  return Boolean(this.providerProfile?.accessRequest);
});

userSchema.methods.verifiedPhone = function verifiedPhone() {
  return this.channels.find((c) => c.kind === 'phone' && c.verificationStatus === 'verified');
};

userSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: this.id,
    profileId: this.profileId,
    firstName: this.firstName,
    lastName: this.lastName,
    name: this.name,
    dateOfBirth: this.dateOfBirth || null,
    email: this.email,
    timezone: this.timezone,
    channels: this.channels.map((c) => ({
      id: c.id,
      kind: c.kind,
      value: c.value,
      verificationStatus: c.verificationStatus,
      useForReminders: c.useForReminders,
      useForEscalationSms: c.useForEscalationSms,
      useForEscalationVoice: c.useForEscalationVoice,
    })),
    quietHours: this.quietHours,
    reminderPreferences: {
      first: this.reminderPreferences?.first || 'sms',
      followUp: this.reminderPreferences?.followUp || 'voice',
    },
    accountTypes: this.accountTypes,
    accountStatus: this.accountStatus,
    mfa: { method: this.mfa?.method || null, enabledAt: this.mfa?.enabledAt || null, recoveryCodesLeft: this.mfa?.recoveryCodes?.length || 0 },
    isAdmin: this.isAdmin,
    isProvider: this.isProvider,
    providerProfile: this.isProvider
      ? { practice: this.providerProfile.practice, professionalId: this.providerProfile.professionalId }
      : undefined,
  };
};

export const User = mongoose.model('User', userSchema);
