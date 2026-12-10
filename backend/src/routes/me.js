import { Router } from 'express';
import Joi from 'joi';
import { IANAZone } from 'luxon';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { codeLimiter } from '../middleware/rateLimit.js';
import { HttpError } from '../utils/httpError.js';
import { addChannel, assertRemovable, sendChannelCode, checkChannelCode } from '../services/channels.js';
import { startTotp, sendSetupCode, enable as enableMfa, disable as disableMfa, regenerateRecoveryCodes } from '../services/mfa.js';
import { retimeForPatient } from '../services/scheduler/occurrences.js';
import { DoseOccurrence, Medication, PatientCaretakerLink, PatientProviderLink } from '../models/index.js';
import { personName, dateOfBirth } from '../utils/validators.js';
import { audit, bySelf } from '../services/audit.js';
import { env } from '../config/env.js';

const router = Router();
router.use(requireAuth);

const hhmm = Joi.string().pattern(/^\d{2}:\d{2}$/);

// What this account can do, built from what it actually has. Nobody picks
// a role: a patient is anyone with their own medications, caretakers or
// providers (approved or asking), or who chose "Track my medications" on
// Get started (accountTypes). One account can be both a patient and
// someone's caretaker. An account with none of this sees Get started.
async function isPatient(user) {
  if (user.accountTypes.includes('patient')) return true;
  const [meds, caretakers, providers] = await Promise.all([
    Medication.exists({ patient: user._id }),
    PatientCaretakerLink.exists({ patient: user._id, status: { $in: ['pending', 'approved'] } }),
    PatientProviderLink.exists({ patient: user._id, status: { $in: ['pending', 'approved'] } }),
  ]);
  return Boolean(meds || caretakers || providers);
}

// A caretaker is anyone caring for someone, or invited to, or asking to.
async function isCaretaker(user) {
  if (user.accountTypes.includes('caretaker')) return true;
  return Boolean(await PatientCaretakerLink.exists({ caretaker: user._id, status: { $in: ['pending', 'approved'] } }));
}

async function buildContexts(user) {
  const contexts = [];
  if (await isPatient(user)) contexts.push({ type: 'patient' });
  const caretakerLinks = await PatientCaretakerLink.find({ caretaker: user._id, status: 'approved' })
    .populate('patient', 'name')
    .lean();
  if (caretakerLinks.length || (await isCaretaker(user))) {
    const patients = [];
    for (const l of caretakerLinks.filter((x) => x.patient)) {
      // A missed dose whose caretaker alert hasn't been acknowledged yet.
      const needsAttention = await DoseOccurrence.exists({
        patient: l.patient._id,
        state: 'missed',
        'escalation.status': { $in: ['active', 'exhausted'] },
      });
      patients.push({ id: l.patient._id, name: l.patient.name, needsAttention: Boolean(needsAttention) });
    }
    contexts.push({ type: 'caretaker', patients });
  }
  if (user.isProvider) contexts.push({ type: 'provider' });
  if (user.isAdmin) contexts.push({ type: 'admin', testTools: env.testTools, demoControls: env.demoControls });
  return contexts;
}

async function pendingCounts(user) {
  const [caretakerRequests, providerRequests, caretakerInvites] = await Promise.all([
    PatientCaretakerLink.countDocuments({ patient: user._id, initiatedBy: 'caretaker', status: 'pending' }),
    PatientProviderLink.countDocuments({ patient: user._id, status: 'pending' }),
    PatientCaretakerLink.countDocuments({ caretaker: user._id, initiatedBy: 'patient', status: 'pending' }),
  ]);
  return { caretakerRequests, providerRequests, caretakerInvites };
}

const SETTING_LABELS = {
  firstName: 'first name',
  lastName: 'last name',
  dateOfBirth: 'date of birth',
  timezone: 'timezone',
  quietHours: 'quiet hours',
  reminderPreferences: 'reminder channels',
  accountTypes: 'what MediMind is used for',
};
function describeSettings(before, after) {
  return Object.entries(SETTING_LABELS)
    .filter(([key]) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null))
    .map(([, label]) => label);
}

router.get('/', async (req, res) => {
  res.json({
    user: req.user.toSafeJSON(),
    contexts: await buildContexts(req.user),
    pending: await pendingCounts(req.user),
  });
});

router.patch(
  '/',
  validate({
    body: Joi.object({
      firstName: personName,
      lastName: personName,
      dateOfBirth,
      timezone: Joi.string().custom((tz, h) => (IANAZone.isValidZone(tz) ? tz : h.error('any.invalid'))),
      quietHours: Joi.object({ start: hhmm.allow(null, ''), end: hhmm.allow(null, '') }),
      reminderPreferences: Joi.object({ first: Joi.string().valid('sms', 'voice'), followUp: Joi.string().valid('sms', 'voice') }),
      accountTypes: Joi.array().items(Joi.string().valid('patient', 'caretaker')).min(1),
    }),
  }),
  async (req, res) => {
    const user = req.user;
    const body = req.valid.body;
    const tzChanged = body.timezone && body.timezone !== user.timezone;
    const before = user.toObject();
    if (body.firstName) user.firstName = body.firstName;
    if (body.lastName) user.lastName = body.lastName;
    if (body.dateOfBirth !== undefined) user.dateOfBirth = body.dateOfBirth || undefined;
    if (body.timezone) user.timezone = body.timezone;
    if (body.quietHours) {
      user.quietHours = body.quietHours.start && body.quietHours.end ? body.quietHours : { start: undefined, end: undefined };
    }
    if (body.reminderPreferences) user.reminderPreferences = { ...user.toObject().reminderPreferences, ...body.reminderPreferences };
    // Accounts can add a home context (e.g. a caretaker starts tracking
    // their own medications); access to others' data still needs links.
    if (body.accountTypes) user.accountTypes = [...new Set([...user.accountTypes, ...body.accountTypes])];
    await user.save();
    if (tzChanged) await retimeForPatient(user);
    const changed = describeSettings(before, user.toObject());
    if (changed.length) await audit(user._id, bySelf(user), 'account', 'settings.updated', `Updated ${changed.join(', ')}`);
    res.json({ user: user.toSafeJSON() });
  },
);

router.post(
  '/channels',
  validate({ body: Joi.object({ kind: Joi.string().valid('email', 'phone').required(), value: Joi.string().required() }) }),
  async (req, res) => {
    const channel = await addChannel(req.user, req.valid.body.kind, req.valid.body.value);
    await req.user.save();
    await audit(req.user._id, bySelf(req.user), 'account', 'contact.added', `Added ${channel.kind} ${channel.value}`);
    res.status(201).json({ channelId: channel.id, user: req.user.toSafeJSON() });
  },
);

router.patch(
  '/channels/:channelId',
  validate({
    body: Joi.object({
      useForReminders: Joi.boolean(),
      useForEscalationSms: Joi.boolean(),
      useForEscalationVoice: Joi.boolean(),
    }),
  }),
  async (req, res) => {
    const channel = req.user.channels.id(req.params.channelId);
    if (!channel) throw new HttpError(404, 'Contact method not found');
    Object.assign(channel, req.valid.body);
    await req.user.save();
    await audit(req.user._id, bySelf(req.user), 'account', 'contact.preferences', `Changed what ${channel.value} is used for`, req.valid.body);
    res.json({ user: req.user.toSafeJSON() });
  },
);

router.delete('/channels/:channelId', async (req, res) => {
  const channel = req.user.channels.id(req.params.channelId);
  if (!channel) throw new HttpError(404, 'Contact method not found');
  assertRemovable(req.user, channel);
  channel.deleteOne();
  await req.user.save();
  await audit(req.user._id, bySelf(req.user), 'account', 'contact.removed', `Removed ${channel.kind} ${channel.value}`);
  res.json({ user: req.user.toSafeJSON() });
});

// ---------- Two-step login (services/mfa.js) ----------
// Turning it on, off, or making new recovery codes asks for the password.

router.post('/mfa/totp', async (req, res) => {
  res.json(await startTotp(req.user));
});

router.post(
  '/mfa/send-code',
  codeLimiter,
  validate({ body: Joi.object({ method: Joi.string().valid('sms', 'email').required() }) }),
  async (req, res) => {
    res.json(await sendSetupCode(req.user, req.valid.body.method));
  },
);

router.post(
  '/mfa/enable',
  validate({
    body: Joi.object({
      method: Joi.string().valid('totp', 'sms', 'email').required(),
      code: Joi.string().trim().max(20).required(),
      password: Joi.string().required(),
    }),
  }),
  async (req, res) => {
    const recoveryCodes = await enableMfa(req.user, req.valid.body);
    res.json({ recoveryCodes, user: req.user.toSafeJSON() });
  },
);

router.post('/mfa/disable', validate({ body: Joi.object({ password: Joi.string().required() }) }), async (req, res) => {
  await disableMfa(req.user, req.valid.body.password);
  res.json({ user: req.user.toSafeJSON() });
});

router.post('/mfa/recovery-codes', validate({ body: Joi.object({ password: Joi.string().required() }) }), async (req, res) => {
  res.json({ recoveryCodes: await regenerateRecoveryCodes(req.user, req.valid.body.password) });
});

router.post(
  '/channels/:channelId/send-code',
  codeLimiter,
  validate({ body: Joi.object({ via: Joi.string().valid('sms', 'call').default('sms') }) }),
  async (req, res) => {
    await sendChannelCode(req.user, req.params.channelId, req.valid.body.via);
    res.json({ sent: true });
  },
);

router.post(
  '/channels/:channelId/check-code',
  codeLimiter,
  validate({ body: Joi.object({ code: Joi.string().trim().pattern(/^\d{4,10}$/).required() }) }),
  async (req, res) => {
    const { channel, replaced } = await checkChannelCode(req.user, req.params.channelId, req.valid.body.code);
    await audit(req.user._id, bySelf(req.user), 'account', replaced ? 'contact.phone_changed' : 'contact.verified',
      replaced ? `Changed phone number from ${replaced} to ${channel.value}` : `Verified ${channel.kind} ${channel.value}`);
    res.json({ user: req.user.toSafeJSON() });
  },
);

export default router;
