import mongoose from 'mongoose';
import {
  User,
  PatientCaretakerLink,
  PatientProviderLink,
} from '../models/index.js';
import { MAX_CARETAKERS, MAX_PRIMARY_CARETAKERS } from '../models/PatientCaretakerLink.js';
import { HttpError } from '../utils/httpError.js';
import { maskContact, parseContact } from '../utils/contact.js';
import { randomToken, sha256 } from '../utils/crypto.js';
import { env } from '../config/env.js';
import { sendMail } from './mailer.js';
import { queueMessage } from './outbound.js';
import { notify } from './notify.js';
import { audit } from './audit.js';

// Linking always needs consent from both sides. The patient always controls
// access level and primary designation. Caps (3 caretakers, 2 primary) are
// checked inside a transaction that also bumps the patient's linksRevision,
// so concurrent approvals conflict.
//
// People are found by a verified email, a verified phone, or their Profile
// ID. An invite link can be accepted from any account: if that account
// doesn't hold the invited email/phone (the invite was forwarded, or the
// person signed up with a different number), the link waits for whoever
// sent the invite to confirm it's the right person. Nobody has to verify a
// contact method that isn't theirs.

const LIVE = ['pending', 'approved'];

async function findUserByContact({ kind, value }) {
  if (kind === 'profile') return User.findOne({ profileId: value, accountStatus: 'active' });
  return User.findOne({ channels: { $elemMatch: { kind, value, verificationStatus: 'verified' } } });
}

function holdsContact(user, contact) {
  if (contact.kind === 'profile') return user.profileId === contact.value;
  return user.channels.some(
    (c) => c.kind === contact.kind && c.value === contact.value && c.verificationStatus === 'verified',
  );
}

const isSelf = (user, contact) => holdsContact(user, contact) || user.email === contact.value;

async function withPatientLock(patientId, fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      await User.updateOne({ _id: patientId }, { $inc: { linksRevision: 1 } }, { session });
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

// Profile ID invites go to the matched account's own (verified) email.
async function sendInvite({ contact, recipient, subject, text, dedupKey }) {
  if (contact.kind === 'profile') {
    if (recipient) await sendMail({ to: recipient.email, subject, text });
  } else if (contact.kind === 'email') {
    await sendMail({ to: contact.value, subject, text });
  } else {
    await queueMessage({ kind: 'invite', tier: 'invite', dedupKey, channel: 'sms', to: contact.value, body: text });
  }
}

function parseOrThrow(raw) {
  const contact = parseContact(raw);
  if (!contact) throw new HttpError(400, 'Enter an email address, a phone number or a Profile ID (MM-XXXX-XXXX)');
  return contact;
}

const ensureAccountType = async (user, type) => {
  if (!user.accountTypes.includes(type)) {
    user.accountTypes.push(type);
    await user.save();
  }
};

const who = (user) => `${user.name} (${user.profileId})`;

// ---------- Caretaker links ----------

export async function patientInviteCaretaker(patient, rawContact) {
  const contact = parseOrThrow(rawContact);
  if (isSelf(patient, contact)) throw new HttpError(400, "You can't add yourself as a caretaker");
  const existing = await findUserByContact(contact);
  // A Profile ID has no inbox to invite, so it must match an account.
  if (contact.kind === 'profile' && !existing) throw new HttpError(404, 'No MediMind account has that Profile ID');

  const live = await PatientCaretakerLink.find({ patient: patient._id, status: { $in: LIVE } }).lean();
  const counting = live.filter((l) => l.status === 'approved' || l.initiatedBy === 'patient');
  if (counting.length >= MAX_CARETAKERS) {
    throw new HttpError(409, 'Maximum of 3. Remove one to add another.');
  }
  const dup = live.find(
    (l) => (existing && l.caretaker?.equals(existing._id)) || l.inviteContact?.value === contact.value,
  );
  if (dup) throw new HttpError(409, 'That person already has a pending or active link with you');

  const token = randomToken();
  const link = await PatientCaretakerLink.create({
    patient: patient._id,
    caretaker: existing?._id ?? null,
    inviteContact: contact,
    initiatedBy: 'patient',
    inviteTokenHash: sha256(token),
  });
  const url = `${env.appBaseUrl}/invite/caretaker/${token}`;
  await sendInvite({
    contact,
    recipient: existing,
    dedupKey: `invite:caretaker:${link.id}`,
    subject: `${patient.name} invited you to be a caretaker on MediMind`,
    text: `MediMind: ${patient.name} invited you to be their caretaker. Review: ${url}`,
  });
  if (existing) {
    await notify(existing._id, {
      kind: 'link_request',
      title: `${patient.name} invited you to be their caretaker`,
      link: '/caretaking',
      dedupKey: `invite:${link.id}`,
    });
  }
  await audit(patient._id, { actor: patient, relation: 'self' }, 'sharing', 'caretaker.invited',
    `Invited a caretaker (${maskContact(contact)})`);
  return link;
}

// Caretaker-initiated. The response is the same whether or not the contact
// matches an account, so this can't be used to probe who's registered.
export async function caretakerRequestPatient(caretaker, rawContact) {
  const contact = parseOrThrow(rawContact);
  if (isSelf(caretaker, contact)) throw new HttpError(400, "You can't send a request to yourself");
  const patient = await findUserByContact(contact);
  // An unknown Profile ID can never be claimed later, so store nothing.
  if (contact.kind === 'profile' && !patient) return null;
  const dup = await PatientCaretakerLink.exists({
    caretaker: caretaker._id,
    status: { $in: LIVE },
    $or: [{ 'inviteContact.value': contact.value }, ...(patient ? [{ patient: patient._id }] : [])],
  });
  if (dup) throw new HttpError(409, 'You already have a pending or active link with this person');

  const link = await PatientCaretakerLink.create({
    patient: patient?._id ?? null,
    caretaker: caretaker._id,
    inviteContact: contact,
    initiatedBy: 'caretaker',
  });
  if (patient) await announceCaretakerRequest(link, caretaker, patient);
  return link;
}

async function announceCaretakerRequest(link, caretaker, patient) {
  await sendMail({
    to: patient.email,
    subject: 'New caretaker request on MediMind',
    text: `${caretaker.name} asked to be linked as your caretaker. Nothing is shared until you approve. Review it: ${env.appBaseUrl}/me/caretakers`,
  });
  await notify(patient._id, {
    kind: 'link_request',
    title: `${caretaker.name} asked to be your caretaker`,
    body: 'Nothing is shared until you approve.',
    link: '/me/caretakers',
    dedupKey: `request:${link.id}`,
  });
}

async function approveCaretakerLink(linkId, session) {
  const link = await PatientCaretakerLink.findById(linkId).session(session);
  const approved = await PatientCaretakerLink.countDocuments({ patient: link.patient, status: 'approved' }).session(session);
  if (approved >= MAX_CARETAKERS) throw new HttpError(409, 'Maximum of 3 caretakers. Remove one to add another.');
  link.status = 'approved';
  link.awaitingConfirmation = false;
  link.respondedAt = new Date();
  // Access defaults stay read-only / non-primary regardless of who initiated.
  await link.save({ session });
  return link;
}

// Whoever still has to consent: the side that didn't initiate, or the
// patient when an invite was accepted from a different account.
function caretakerLinkResponder(link) {
  if (link.awaitingConfirmation || link.initiatedBy === 'caretaker') return link.patient;
  return link.caretaker;
}

export async function respondToCaretakerLink(user, linkId, approve) {
  const link = await PatientCaretakerLink.findById(linkId);
  if (!link || link.status !== 'pending') throw new HttpError(404, 'Request not found');
  if (!caretakerLinkResponder(link)?.equals(user._id)) throw new HttpError(404, 'Request not found');
  const [patient, caretaker] = await Promise.all([User.findById(link.patient), User.findById(link.caretaker)]);
  const byPatient = user._id.equals(link.patient);
  const by = { actor: user, relation: byPatient ? 'self' : 'caretaker' };

  if (!approve) {
    link.status = 'declined';
    link.awaitingConfirmation = false;
    link.respondedAt = new Date();
    await link.save();
    await audit(link.patient, by, 'sharing', 'caretaker.declined', `Declined caretaker link with ${who(byPatient ? caretaker : patient)}`);
    return link;
  }
  const approved = await withPatientLock(link.patient, (session) => approveCaretakerLink(link._id, session));
  await audit(link.patient, by, 'sharing', 'caretaker.linked', `${who(caretaker)} is now a caretaker (read-only)`);
  const other = byPatient ? caretaker : patient;
  await notify(other._id, {
    kind: 'link_accepted',
    title: byPatient ? `${patient.name} approved you as a caretaker` : `${caretaker.name} is now your caretaker`,
    link: byPatient ? `/caretaking/patients/${patient.id}/dashboard` : '/me/caretakers',
    dedupKey: `accepted:${link.id}`,
  });
  return approved;
}

// Patient-only: access level, primary flag, label.
export async function updateCaretakerLink(patient, linkId, changes) {
  const link = await PatientCaretakerLink.findOne({ _id: linkId, patient: patient._id, status: 'approved' }).populate('caretaker', 'name profileId');
  if (!link) throw new HttpError(404, 'Caretaker not found');

  const updated = await withPatientLock(patient._id, async (session) => {
    const fresh = await PatientCaretakerLink.findById(link._id).session(session);
    if (changes.isPrimary === true && !fresh.isPrimary) {
      const primaries = await PatientCaretakerLink.countDocuments({
        patient: patient._id,
        status: 'approved',
        isPrimary: true,
      }).session(session);
      if (primaries >= MAX_PRIMARY_CARETAKERS) {
        throw new HttpError(409, 'Two caretakers are already primary. Unmark one first.');
      }
    }
    for (const key of ['accessLevel', 'isPrimary', 'relationshipLabel']) {
      if (changes[key] !== undefined) fresh[key] = changes[key];
    }
    await fresh.save({ session });
    return fresh;
  });

  const by = { actor: patient, relation: 'self' };
  if (changes.accessLevel && changes.accessLevel !== link.accessLevel) {
    await audit(patient._id, by, 'sharing', 'caretaker.access_changed',
      `Changed ${link.caretaker.name}'s access to ${changes.accessLevel === 'edit' ? 'edit' : 'read-only'}`);
  }
  if (changes.isPrimary !== undefined && changes.isPrimary !== link.isPrimary) {
    await audit(patient._id, by, 'sharing', 'caretaker.primary_changed',
      `${changes.isPrimary ? 'Made' : 'Removed'} ${link.caretaker.name} ${changes.isPrimary ? 'a primary caretaker' : 'as primary caretaker'}`);
  }
  return updated;
}

// Either side can end a link (or cancel their own pending request).
// Enforced on the very next request because access is resolved per request.
export async function removeCaretakerLink(user, linkId) {
  const link = await PatientCaretakerLink.findOne({
    _id: linkId,
    status: { $in: LIVE },
    $or: [{ patient: user._id }, { caretaker: user._id }],
  });
  if (!link) throw new HttpError(404, 'Link not found');
  const wasApproved = link.status === 'approved';
  link.status = 'revoked';
  link.isPrimary = false;
  link.awaitingConfirmation = false;
  link.revokedAt = new Date();
  await link.save();
  if (link.patient) {
    const byPatient = user._id.equals(link.patient);
    const caretaker = link.caretaker ? await User.findById(link.caretaker).select('name profileId') : null;
    const summary = wasApproved
      ? byPatient
        ? `Removed ${caretaker?.name} as a caretaker`
        : `${caretaker?.name} stopped being a caretaker`
      : 'Cancelled a pending caretaker request';
    await audit(link.patient, { actor: user, relation: byPatient ? 'self' : 'caretaker' }, 'sharing', 'caretaker.removed', summary);
  }
  return link;
}

// ---------- Provider links ----------

export async function providerInvitePatient(provider, rawContact) {
  const contact = parseOrThrow(rawContact);
  if (isSelf(provider, contact)) throw new HttpError(400, "You can't link to yourself");
  const patient = await findUserByContact(contact);
  if (contact.kind === 'profile' && !patient) throw new HttpError(404, 'No MediMind account has that Profile ID');
  const dup = await PatientProviderLink.exists({
    provider: provider._id,
    status: { $in: LIVE },
    $or: [{ 'inviteContact.value': contact.value }, ...(patient ? [{ patient: patient._id }] : [])],
  });
  if (dup) throw new HttpError(409, 'You already have a pending or active link with this patient');

  const token = randomToken();
  const link = await PatientProviderLink.create({
    patient: patient?._id ?? null,
    provider: provider._id,
    inviteContact: contact,
    inviteTokenHash: sha256(token),
  });
  const url = `${env.appBaseUrl}/invite/provider/${token}`;
  await sendInvite({
    contact,
    recipient: patient,
    dedupKey: `invite:provider:${link.id}`,
    subject: `${provider.name} wants to link with you on MediMind`,
    text: `MediMind: ${provider.name} (${provider.providerProfile?.practice || 'care provider'}) asked to link with your account. Review: ${url}`,
  });
  if (patient) {
    await notify(patient._id, {
      kind: 'link_request',
      title: `${provider.name} asked to link as your care provider`,
      body: provider.providerProfile?.practice,
      link: '/me/providers',
      dedupKey: `invite:${link.id}`,
    });
  }
  return link;
}

async function approveProviderLink(link, actor, relation) {
  link.status = 'approved';
  link.awaitingConfirmation = false;
  link.respondedAt = new Date();
  await link.save();
  const [provider, patient] = await Promise.all([User.findById(link.provider), User.findById(link.patient)]);
  await audit(link.patient, { actor, relation }, 'sharing', 'provider.linked', `${provider.name} (${provider.providerProfile?.practice || 'care provider'}) was linked`);
  const notifyProvider = relation === 'self';
  await notify(notifyProvider ? provider._id : patient._id, {
    kind: 'link_accepted',
    title: notifyProvider ? `${patient.name} approved your link request` : `${provider.name} is now linked as your care provider`,
    link: notifyProvider ? `/provider/patients/${patient.id}/dashboard` : '/me/providers',
    dedupKey: `accepted:${link.id}`,
  });
  return link;
}

async function declineProviderLink(link, actor, relation) {
  link.status = 'declined';
  link.awaitingConfirmation = false;
  link.respondedAt = new Date();
  await link.save();
  await audit(link.patient, { actor, relation }, 'sharing', 'provider.declined', 'Declined a care provider link request');
  return link;
}

// Patient answering a provider's request.
export async function respondToProviderLink(patient, linkId, approve) {
  const link = await PatientProviderLink.findOne({ _id: linkId, patient: patient._id, status: 'pending', awaitingConfirmation: false });
  if (!link) throw new HttpError(404, 'Request not found');
  return approve ? approveProviderLink(link, patient, 'self') : declineProviderLink(link, patient, 'self');
}

// Provider confirming that the account that accepted their invite is the
// patient they meant.
export async function providerConfirmLink(provider, linkId, approve) {
  const link = await PatientProviderLink.findOne({ _id: linkId, provider: provider._id, status: 'pending', awaitingConfirmation: true });
  if (!link) throw new HttpError(404, 'Request not found');
  return approve ? approveProviderLink(link, provider, 'provider') : declineProviderLink(link, provider, 'provider');
}

// Medications the provider prescribed stay; only future access ends.
export async function removeProviderLink(user, linkId) {
  const link = await PatientProviderLink.findOne({
    _id: linkId,
    status: { $in: LIVE },
    $or: [{ patient: user._id }, { provider: user._id }],
  });
  if (!link) throw new HttpError(404, 'Link not found');
  const wasApproved = link.status === 'approved';
  link.status = 'revoked';
  link.awaitingConfirmation = false;
  link.revokedAt = new Date();
  await link.save();
  if (link.patient && wasApproved) {
    const byPatient = user._id.equals(link.patient);
    const provider = await User.findById(link.provider).select('name');
    await audit(link.patient, { actor: user, relation: byPatient ? 'self' : 'provider' }, 'sharing', 'provider.removed',
      byPatient ? `Unlinked care provider ${provider.name}` : `${provider.name} unlinked from your account`);
  }
  return link;
}

// ---------- Invite links ----------

const INVITE_MODELS = { caretaker: PatientCaretakerLink, provider: PatientProviderLink };

export async function describeInvite(kind, token) {
  const Model = INVITE_MODELS[kind];
  if (!Model) throw new HttpError(404, 'Invite not found');
  const link = await Model.findOne({ inviteTokenHash: sha256(token), status: 'pending', awaitingConfirmation: false })
    .populate(kind === 'caretaker' ? 'patient' : 'provider', 'name providerProfile.practice');
  if (!link) throw new HttpError(404, 'This invite is no longer valid');
  const inviter = kind === 'caretaker' ? link.patient : link.provider;
  return {
    kind,
    inviterName: inviter?.name,
    practice: kind === 'provider' ? inviter?.providerProfile?.practice : undefined,
    contactKind: link.inviteContact.kind,
    sentTo: maskContact(link.inviteContact),
  };
}

// Accept from whatever account the person is signed in to. If that account
// holds the invited contact, the link is approved now. Otherwise the
// inviter has to confirm it's the right person first.
export async function acceptInvite(user, kind, token) {
  const Model = INVITE_MODELS[kind];
  if (!Model) throw new HttpError(404, 'Invite not found');
  const link = await Model.findOne({ inviteTokenHash: sha256(token), status: 'pending', awaitingConfirmation: false });
  if (!link) throw new HttpError(404, 'This invite is no longer valid');
  const field = kind === 'caretaker' ? 'caretaker' : 'patient';
  const inviterField = kind === 'caretaker' ? 'patient' : 'provider';
  if (link[inviterField].equals(user._id)) throw new HttpError(400, "You can't accept your own invite");
  if (link[field] && !link[field].equals(user._id)) {
    throw new HttpError(409, 'This invite was sent to a different MediMind account. Sign in to that account to accept it.');
  }

  const direct = Boolean(link[field]) || holdsContact(user, link.inviteContact);
  link[field] = user._id;
  link.awaitingConfirmation = !direct;
  try {
    await link.save();
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, "You're already linked with this person");
    throw err;
  }
  await ensureAccountType(user, kind === 'caretaker' ? 'caretaker' : 'patient');

  if (direct) {
    return kind === 'caretaker' ? respondToCaretakerLink(user, link._id, true) : respondToProviderLink(user, link._id, true);
  }

  const inviter = await User.findById(link[inviterField]);
  await notify(inviter._id, {
    kind: 'link_confirm',
    title: `Confirm ${user.name} (${user.profileId})`,
    body: `Accepted the invite you sent to ${maskContact(link.inviteContact)} from a different ${link.inviteContact.kind === 'phone' ? 'number' : 'account'}. Check it's the right person.`,
    link: kind === 'caretaker' ? '/me/caretakers' : '/provider/add',
    dedupKey: `confirm:${link.id}`,
  });
  return link;
}

// When someone verifies a contact, attach any pending requests addressed to
// it that had no account yet, so they show up in that person's pending list.
export async function claimInvitesForContact(user, kind, value) {
  const claims = [
    [PatientCaretakerLink, { initiatedBy: 'patient', caretaker: null }, 'caretaker', 'patient'],
    [PatientCaretakerLink, { initiatedBy: 'caretaker', patient: null }, 'patient', 'caretaker'],
    [PatientProviderLink, { patient: null }, 'patient', 'provider'],
  ];
  for (const [Model, filter, field, otherField] of claims) {
    const links = await Model.find({ ...filter, status: 'pending', 'inviteContact.kind': kind, 'inviteContact.value': value });
    for (const link of links) {
      if (link[otherField]?.equals(user._id)) continue;
      link[field] = user._id;
      try {
        await link.save();
      } catch (err) {
        if (err.code !== 11000) throw err;
        // A live link between these two already exists.
        await Model.updateOne({ _id: link._id }, { status: 'declined', [field]: null });
        continue;
      }
      // A caretaker's request just found its patient: tell the patient.
      if (Model === PatientCaretakerLink && field === 'patient') {
        const caretaker = await User.findById(link.caretaker);
        if (caretaker) await announceCaretakerRequest(link, caretaker, user);
      }
    }
  }
}
