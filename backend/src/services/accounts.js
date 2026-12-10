import mongoose from 'mongoose';
import { env } from '../config/env.js';
import {
  AccessLog,
  AlertRule,
  AuditEvent,
  CaretakerAlert,
  DoseChange,
  DoseOccurrence,
  InboundMessage,
  Medication,
  MessageLog,
  Notification,
  PatientCaretakerLink,
  PatientProviderLink,
  Prompt,
  ProviderAlert,
  SideEffectNote,
  User,
} from '../models/index.js';
import { HttpError } from '../utils/httpError.js';

// Account administration. Admins see identity and relationships only,
// never medications or health data.

// Roles for many users at once, built the same way as GET /api/me: from
// what each account has, not a stored role.
export async function rolesFor(users) {
  const ids = users.map((u) => u._id);
  const live = { $in: ['pending', 'approved'] };
  const [medPatients, ctAsPatient, ctAsCaretaker, pvAsPatient] = await Promise.all([
    Medication.distinct('patient', { patient: { $in: ids } }),
    PatientCaretakerLink.aggregate([{ $match: { patient: { $in: ids }, status: live } }, { $group: { _id: '$patient', n: { $sum: 1 } } }]),
    PatientCaretakerLink.aggregate([{ $match: { caretaker: { $in: ids }, status: live } }, { $group: { _id: '$caretaker', n: { $sum: 1 } } }]),
    PatientProviderLink.aggregate([{ $match: { patient: { $in: ids }, status: live } }, { $group: { _id: '$patient', n: { $sum: 1 } } }]),
  ]);
  const count = (rows) => new Map(rows.map((r) => [String(r._id), r.n]));
  const caretakers = count(ctAsPatient);
  const caringFor = count(ctAsCaretaker);
  const providers = count(pvAsPatient);
  const withMeds = new Set(medPatients.map(String));
  const providerPatients = new Map(
    (await PatientProviderLink.aggregate([{ $match: { provider: { $in: ids }, status: 'approved' } }, { $group: { _id: '$provider', n: { $sum: 1 } } }])).map((r) => [String(r._id), r.n]),
  );

  return new Map(
    users.map((u) => {
      const id = String(u._id);
      const roles = [];
      if (u.accountTypes?.includes('patient') || withMeds.has(id) || caretakers.has(id) || providers.has(id)) roles.push('patient');
      if (u.accountTypes?.includes('caretaker') || caringFor.has(id)) roles.push('caretaker');
      if (u.providerProfile?.accessRequest) roles.push('provider');
      if (u.isAdmin) roles.push('admin');
      return [id, { roles, links: { caretakers: caretakers.get(id) || 0, caringFor: caringFor.get(id) || 0, providerPatients: providerPatients.get(id) || 0 } }];
    }),
  );
}

// Admins can't act on themselves or on other admins (admin accounts are
// managed through ADMIN_EMAIL / ADMIN_PASSWORD, not the UI).
// The main admin is the account set in ADMIN_EMAIL. Only it can disable,
// delete or reset other admins; other admins can add admins but not change
// them. Nobody acts on their own account here.
export const isMainAdmin = (user) => Boolean(env.admin.email) && user.isAdmin && user.email === env.admin.email.toLowerCase();

export const canManage = (admin, user) => !user._id.equals(admin._id) && (!user.isAdmin || isMainAdmin(admin));

export async function loadManageable(admin, id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Account not found');
  const user = await User.findById(id);
  if (!user) throw new HttpError(404, 'Account not found');
  if (user._id.equals(admin._id)) throw new HttpError(400, "You can't do this to your own account");
  if (!canManage(admin, user)) throw new HttpError(403, 'Only the main admin can change admin accounts');
  return user;
}

// Disabling: sign-in refused, every session ends (tokenVersion), reminders
// and escalations to this person stop (both skip disabled accounts).
export async function setDisabled(user, disabled) {
  if (disabled) {
    user.accountStatus = 'disabled';
    user.tokenVersion += 1;
  } else {
    const emailOk = user.channels.some((c) => c.kind === 'email' && c.value === user.email && c.verificationStatus === 'verified');
    const phoneOk = user.channels.some((c) => c.kind === 'phone' && c.verificationStatus === 'verified');
    user.accountStatus = emailOk && phoneOk ? 'active' : 'pending_verification';
  }
  await user.save();
  return user;
}

// Care provider access removed: the account stays a normal account, its
// patient links end (medications it prescribed stay with the patients) and
// its alert rules stop.
export async function revokeProvider(user) {
  if (!user.providerProfile?.accessRequest) throw new HttpError(409, 'This account is not a care provider');
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      user.providerProfile = undefined;
      await user.save({ session });
      await PatientProviderLink.updateMany(
        { provider: user._id, status: { $in: ['pending', 'approved'] } },
        { $set: { status: 'revoked', revokedAt: new Date(), awaitingConfirmation: false } },
        { session },
      );
      await AlertRule.updateMany({ provider: user._id }, { $set: { active: false } }, { session });
    });
  } finally {
    await session.endSession();
  }
  return user;
}

// Permanent deletion of the account and the personal data that belongs to
// it, in one transaction. Records about OTHER people that this person
// touched (their notes on someone's medication, audit entries on another
// patient's record) stay with that patient, attributed to a deleted user.
export async function deleteAccount(user) {
  const id = user._id;
  const session = await mongoose.startSession();
  const removed = {};
  const del = async (name, Model, filter) => {
    const r = await Model.deleteMany(filter, { session });
    removed[name] = r.deletedCount;
  };
  try {
    await session.withTransaction(async () => {
      await del('medications', Medication, { patient: id });
      await del('doses', DoseOccurrence, { patient: id });
      await del('messages', MessageLog, { $or: [{ patient: id }, { recipient: id }] });
      await del('notifications', Notification, { $or: [{ user: id }, { patient: id }] });
      await del('prompts', Prompt, { $or: [{ user: id }, { patient: id }] });
      await del('inboundMessages', InboundMessage, { $or: [{ user: id }, { patient: id }] });
      await del('doseChanges', DoseChange, { $or: [{ patient: id }, { actor: id }] });
      await del('caretakerAlerts', CaretakerAlert, { patient: id });
      await del('sideEffectNotes', SideEffectNote, { patient: id });
      await del('caretakerLinks', PatientCaretakerLink, { $or: [{ patient: id }, { caretaker: id }] });
      await del('providerLinks', PatientProviderLink, { $or: [{ patient: id }, { provider: id }] });
      await del('alertRules', AlertRule, { $or: [{ provider: id }, { patient: id }] });
      await del('providerAlerts', ProviderAlert, { $or: [{ provider: id }, { patient: id }] });
      await del('auditEvents', AuditEvent, { patient: id });
      await del('accessLogs', AccessLog, { patient: id });
      await User.deleteOne({ _id: id }, { session });
    });
  } finally {
    await session.endSession();
  }
  return removed;
}
