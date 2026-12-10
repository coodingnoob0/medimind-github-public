import { Router } from 'express';
import Joi from 'joi';
import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { requireAuth, requireActive } from '../middleware/auth.js';
import { requirePatientAccess } from '../middleware/patientAccess.js';
import { validate } from '../middleware/validate.js';
import { codeLimiter, inviteLimiter } from '../middleware/rateLimit.js';
import {
  AccessLog,
  AuditEvent,
  DoseOccurrence,
  InboundMessage,
  Medication,
  MessageLog,
  PatientCaretakerLink,
  PatientProviderLink,
  SideEffectNote,
  User,
} from '../models/index.js';
import { MAX_CARETAKERS, MAX_PRIMARY_CARETAKERS } from '../models/PatientCaretakerLink.js';
import { HttpError } from '../utils/httpError.js';
import { deliverableChannels } from '../utils/channels.js';
import { maskContact } from '../utils/contact.js';
import { editRules, createMedication, updateMedication, discontinueMedication } from '../services/medications.js';
import { confirmOccurrence, skipOccurrence, snoozeOccurrence } from '../services/doses.js';
import { acknowledgeAlert } from '../services/caretakerAlerts.js';
import { planGroups } from '../services/scheduler/grouping.js';
import { adherenceReport, doseHistory } from '../services/adherence.js';
import { MAX_SNOOZES } from '../services/scheduler/timing.js';
import { historyToCsv, historyToPdf } from '../services/export.js';
import { getDrug } from '../services/dpd.js';
import { addChannel, sendChannelCode, checkChannelCode } from '../services/channels.js';
import { audit, byRequest } from '../services/audit.js';
import {
  patientInviteCaretaker,
  respondToCaretakerLink,
  updateCaretakerLink,
  removeCaretakerLink,
  respondToProviderLink,
  removeProviderLink,
} from '../services/links.js';

// Every route that touches a patient's data lives under /:patientId and
// goes through requirePatientAccess. No exceptions.
const router = Router();
router.use(requireAuth, requireActive);

const P = '/:patientId';
const hhmm = Joi.string().pattern(/^\d{2}:\d{2}$/);
const objectId = Joi.string().hex().length(24);

async function loadPatient(req) {
  const patient = await User.findById(req.access.patientId);
  if (!patient) throw new HttpError(404, 'Not found');
  return patient;
}

async function loadMedication(req) {
  if (!mongoose.isValidObjectId(req.params.medicationId)) throw new HttpError(404, 'Medication not found');
  const med = await Medication.findOne({ _id: req.params.medicationId, patient: req.access.patientId });
  if (!med) throw new HttpError(404, 'Medication not found');
  return med;
}

async function loadOccurrence(req) {
  if (!mongoose.isValidObjectId(req.params.occurrenceId)) throw new HttpError(404, 'Dose not found');
  const occ = await DoseOccurrence.findOne({ _id: req.params.occurrenceId, patient: req.access.patientId });
  if (!occ) throw new HttpError(404, 'Dose not found');
  return occ;
}

function capabilities(access) {
  const { patientId: _p, ...caps } = access;
  return caps;
}

function doseJson(o) {
  return {
    id: o._id,
    medication: o.medication?._id
      ? { id: o.medication._id, name: o.medication.name, strength: o.medication.strength }
      : o.medication,
    scheduledTime: o.scheduledTime,
    localDate: o.localDate,
    localTime: o.localTime,
    state: o.state,
    late: o.late,
    urgency: o.urgency,
    snoozedUntil: o.snoozedUntil,
    confirmedAt: o.confirmedAt,
    confirmationChannel: o.confirmationChannel,
    deliveryFailureReason: o.deliveryFailureReason,
    patientReport: o.patientReport,
    snoozeCount: o.snoozeCount || 0,
    confirmedBy: o.confirmedBy?.name ? { id: o.confirmedBy._id, name: o.confirmedBy.name } : undefined,
    escalation: o.escalation
      ? {
          status: o.escalation.status,
          notifiedCount: o.escalation.notified?.length || 0,
          acknowledgedAt: o.escalation.acknowledgedAt,
          acknowledgedBy: o.escalation.acknowledgedBy?.name ? { name: o.escalation.acknowledgedBy.name } : undefined,
        }
      : undefined,
  };
}

// Reminder messages per dose. Doses close together share one reminder,
// which lists every dose it covers.
async function remindersByDose(doses) {
  const ids = doses.map((d) => d._id);
  if (!ids.length) return new Map();
  const logs = await MessageLog.find({ $or: [{ doses: { $in: ids } }, { occurrence: { $in: ids } }], kind: 'reminder' })
    .select('occurrence doses tier channel status createdAt updatedAt errorCode keypressAt')
    .sort({ createdAt: 1 })
    .lean();
  const byDose = new Map();
  for (const l of logs) {
    const covered = l.doses?.length ? l.doses : [l.occurrence];
    for (const id of covered) {
      const key = String(id);
      if (!byDose.has(key)) byDose.set(key, []);
      byDose.get(key).push({ tier: l.tier, channel: l.channel, status: l.status, sentAt: l.createdAt, updatedAt: l.updatedAt, errorCode: l.errorCode });
    }
  }
  return byDose;
}

// When each of today's doses is (or was) reminded: its group's time once
// grouped, otherwise the group it's planned into (same grouping the engine
// uses). A group's time is its earliest dose, which is the engine's anchor;
// admin demo controls move the anchor, and the schedule must not show that.
function reminderTimes(doses) {
  const at = new Map();
  const earliest = new Map();
  for (const d of doses) {
    if (!d.groupKey) continue;
    const t = earliest.get(d.groupKey);
    if (!t || d.scheduledTime < t) earliest.set(d.groupKey, d.scheduledTime);
  }
  for (const d of doses) if (d.groupTime) at.set(String(d._id), earliest.get(d.groupKey) || d.groupTime);
  const waiting = doses.filter((d) => d.state === 'scheduled' && !d.groupKey);
  for (const group of planGroups(waiting)) for (const d of group) at.set(String(d._id), group[0].scheduledTime);
  return at;
}

// Who this patient is, and what the caller may do. Drives the "Viewing:"
// banner and which controls the UI enables.
router.get(P, requirePatientAccess('view'), async (req, res) => {
  const patient = await loadPatient(req);
  res.json({
    patient: { id: patient._id, name: patient.name, timezone: patient.timezone },
    relation: req.access.relation,
    capabilities: capabilities(req.access),
  });
});

// ---------- Dashboard ----------

router.get(`${P}/summary`, requirePatientAccess('view'), async (req, res) => {
  const patient = await loadPatient(req);
  const zone = patient.timezone;
  const dayStart = DateTime.now().setZone(zone).startOf('day');
  const today = await DoseOccurrence.find({
    patient: patient._id,
    scheduledTime: { $gte: dayStart.toJSDate(), $lt: dayStart.plus({ days: 1 }).toJSDate() },
    state: { $ne: 'cancelled' },
  })
    .populate('medication', 'name strength')
    .populate('confirmedBy', 'name')
    .populate('escalation.acknowledgedBy', 'name')
    .sort({ scheduledTime: 1 })
    .lean();
  const reminders = await remindersByDose(today);
  const reminderAt = reminderTimes(today);

  const monthStart = DateTime.now().setZone(zone).startOf('month').toJSDate();
  const snapshot = await adherenceReport(patient._id, { from: monthStart, to: new Date(), zone });

  const alerts = [];
  const missedToday = today.filter((o) => o.state === 'missed').length;
  if (missedToday) alerts.push({ kind: 'missed', message: `${missedToday} missed dose${missedToday > 1 ? 's' : ''} today` });
  const failedToday = today.filter((o) => o.state === 'delivery_failed').length;
  if (failedToday) {
    alerts.push({
      kind: 'delivery_failed',
      message: `${failedToday} reminder${failedToday > 1 ? 's' : ''} today could not be delivered. These don't count against adherence.`,
    });
  }
  if (!deliverableChannels(patient, 'reminder').length) {
    alerts.push({ kind: 'no_channel', message: 'No verified phone is set to receive reminders' });
  }
  if (req.access.relation === 'self') {
    const caretakers = await PatientCaretakerLink.countDocuments({ patient: patient._id, status: 'approved' });
    if (!caretakers) alerts.push({ kind: 'no_caretaker', message: 'No caretaker linked yet' });
    const pending =
      (await PatientCaretakerLink.countDocuments({ patient: patient._id, initiatedBy: 'caretaker', status: 'pending' })) +
      (await PatientProviderLink.countDocuments({ patient: patient._id, status: 'pending' }));
    if (pending) alerts.push({ kind: 'pending_requests', message: `${pending} link request${pending > 1 ? 's' : ''} waiting for your approval` });
  }
  const lowSupply = await Medication.find({
    patient: patient._id,
    status: 'active',
    refillNotifiedAt: { $exists: true },
  }).select('name').lean();
  for (const m of lowSupply) alerts.push({ kind: 'refill', message: `Running low: ${m.name}` });

  res.json({
    patient: { id: patient._id, name: patient.name, timezone: zone },
    relation: req.access.relation,
    capabilities: capabilities(req.access),
    alerts,
    today: today.map((o) => ({ ...doseJson(o), reminderAt: reminderAt.get(String(o._id)), reminders: reminders.get(String(o._id)) || [] })),
    limits: { maxSnoozes: MAX_SNOOZES },
    snapshot: {
      onTime: snapshot.totals.onTime,
      counted: snapshot.totals.confirmed + snapshot.totals.missed + snapshot.totals.skipped,
      rate: snapshot.totals.rate,
    },
  });
});

// ---------- Medications ----------

const scheduleSchema = Joi.object({
  times: Joi.array().items(hhmm).max(12),
  daysOfWeek: Joi.array().items(Joi.number().integer().min(0).max(6)).max(7),
  startDate: Joi.date().allow(null),
  endDate: Joi.date().allow(null),
});
const medicationFields = {
  name: Joi.string().trim().min(1).max(120),
  dpdDrugCode: Joi.string().trim().max(20).allow('', null),
  din: Joi.string().trim().pattern(/^\d{8}$/).allow('', null),
  dosageForm: Joi.string().trim().max(80).allow('', null),
  strength: Joi.string().trim().max(80).allow('', null),
  scheduleType: Joi.string().valid('scheduled', 'prn'),
  schedule: scheduleSchema,
  prnInstructions: Joi.string().trim().max(300).allow('', null),
  urgency: Joi.string().valid('standard', 'critical'),
  exactTime: Joi.boolean(),
  textLabel: Joi.string().trim().max(40).allow('', null),
  supply: Joi.object({
    quantityOnHand: Joi.number().min(0).allow(null),
    unitsPerDose: Joi.number().min(0),
  }),
  refillThreshold: Joi.number().min(0).allow(null),
  notes: Joi.string().trim().max(2000).allow('', null),
};

router.get(`${P}/medications`, requirePatientAccess('view'), async (req, res) => {
  const status = req.query.status === 'discontinued' ? 'discontinued' : 'active';
  const meds = await Medication.find({ patient: req.access.patientId, status }).sort({ name: 1 });
  const recentMisses = await DoseOccurrence.aggregate([
    {
      $match: {
        patient: req.access.patientId,
        state: 'missed',
        scheduledTime: { $gte: new Date(Date.now() - 48 * 3600 * 1000) },
      },
    },
    { $group: { _id: '$medication' } },
  ]);
  const missedSet = new Set(recentMisses.map((r) => r._id.toString()));
  const medications = [];
  for (const m of meds) {
    medications.push({
      ...m.toObject(),
      id: m._id,
      badge: m.scheduleType === 'prn' ? 'prn' : missedSet.has(m.id) ? 'missed_recently' : 'on_track',
      editRules: await editRules(m, req.access, req.user._id),
    });
  }
  res.json({ medications, capabilities: capabilities(req.access) });
});

router.post(
  `${P}/medications`,
  requirePatientAccess('editMedications'),
  validate({
    body: Joi.object({
      ...medicationFields,
      name: medicationFields.name.required(),
      scheduleType: medicationFields.scheduleType.required(),
    }),
  }),
  async (req, res) => {
    const body = req.valid.body;
    if (body.scheduleType === 'scheduled' && !body.schedule?.times?.length) {
      throw new HttpError(400, 'A scheduled medication needs at least one time');
    }
    const med = await createMedication(req.access, req.user, body);
    res.status(201).json({ medication: { ...med.toObject(), id: med._id } });
  },
);

router.get(`${P}/medications/:medicationId`, requirePatientAccess('view'), async (req, res) => {
  const med = await loadMedication(req);
  const history = await DoseOccurrence.find({
    medication: med._id,
    scheduledTime: { $gte: new Date(Date.now() - 14 * 24 * 3600 * 1000), $lte: new Date(Date.now() + 24 * 3600 * 1000) },
    state: { $ne: 'cancelled' },
  })
    .sort({ scheduledTime: -1 })
    .lean();
  const notes = await SideEffectNote.find({ medication: med._id }).populate('author', 'name').sort({ createdAt: -1 }).lean();
  const owner = await User.findById(med.owner).select('name').lean();
  const nextDose = await DoseOccurrence.findOne({ medication: med._id, state: { $in: ['scheduled', 'reminded', 'snoozed'] } })
    .sort({ scheduledTime: 1 })
    .select('scheduledTime state')
    .lean();
  res.json({
    nextDose: nextDose ? { scheduledTime: nextDose.scheduledTime, state: nextDose.state } : null,
    medication: { ...med.toObject(), id: med._id, ownerName: owner?.name },
    editRules: await editRules(med, req.access, req.user._id),
    history: history.map(doseJson),
    notes: notes.map((n) => ({ id: n._id, note: n.note, severity: n.severity, author: n.author?.name, createdAt: n.createdAt })),
    drug: med.dpdDrugCode ? await getDrug(Number(med.dpdDrugCode)) : null,
    capabilities: capabilities(req.access),
  });
});

// Field-level rules (source/owner, caretaker times-only) live in the service.
router.patch(
  `${P}/medications/:medicationId`,
  requirePatientAccess('view'),
  validate({ body: Joi.object(medicationFields).min(1) }),
  async (req, res) => {
    const med = await loadMedication(req);
    const updated = await updateMedication(med, req.access, req.user, req.valid.body);
    res.json({ medication: { ...updated.toObject(), id: updated._id } });
  },
);

router.post(`${P}/medications/:medicationId/discontinue`, requirePatientAccess('view'), async (req, res) => {
  const med = await loadMedication(req);
  await discontinueMedication(med, req.access, req.user);
  res.json({ status: 'discontinued' });
});

// Side-effect notes: anyone who can view can read; patient, providers and
// edit-access caretakers can add.
router.post(
  `${P}/medications/:medicationId/notes`,
  requirePatientAccess('view'),
  validate({
    body: Joi.object({
      note: Joi.string().trim().min(1).max(2000).required(),
      severity: Joi.string().valid('mild', 'moderate', 'severe').default('mild'),
    }),
  }),
  async (req, res) => {
    if (!(req.access.relation === 'self' || req.access.relation === 'provider' || req.access.editSchedule)) {
      throw new HttpError(403, 'Read-only access');
    }
    const med = await loadMedication(req);
    const note = await SideEffectNote.create({
      patient: req.access.patientId,
      medication: med._id,
      author: req.user._id,
      ...req.valid.body,
    });
    await audit(req.access.patientId, byRequest(req), 'medications', 'note.added',
      `Added a ${note.severity} side-effect note on ${med.name}`, { medication: med._id });
    res.status(201).json({ note: { id: note._id, note: note.note, severity: note.severity, author: req.user.name, createdAt: note.createdAt } });
  },
);

// ---------- Doses ----------

router.get(
  `${P}/doses`,
  requirePatientAccess('view'),
  validate({ query: Joi.object({ from: Joi.date().required(), to: Joi.date().required() }) }),
  async (req, res) => {
    const { from, to } = req.valid.query;
    if (to - from > 93 * 24 * 3600 * 1000) throw new HttpError(400, 'Range too large (max 93 days)');
    const rows = await DoseOccurrence.find({
      patient: req.access.patientId,
      scheduledTime: { $gte: from, $lt: to },
      state: { $ne: 'cancelled' },
    })
      .populate('medication', 'name strength')
      .sort({ scheduledTime: 1 })
      .lean();
    res.json({ doses: rows.map(doseJson) });
  },
);

router.post(`${P}/doses/:occurrenceId/confirm`, requirePatientAccess('confirmDoses'), async (req, res) => {
  const occ = await confirmOccurrence(await loadOccurrence(req), req.user._id, 'web');
  res.json({ dose: doseJson(occ) });
});

router.post(`${P}/doses/:occurrenceId/skip`, requirePatientAccess('confirmDoses'), async (req, res) => {
  const occ = await skipOccurrence(await loadOccurrence(req), req.user._id, new Date(), 'web');
  res.json({ dose: doseJson(occ) });
});

router.post(`${P}/doses/:occurrenceId/snooze`, requirePatientAccess('confirmDoses'), async (req, res) => {
  const occ = await snoozeOccurrence(await loadOccurrence(req), new Date(), { actorId: req.user._id, channel: 'web' });
  res.json({ dose: doseJson(occ) });
});

// A caretaker acknowledging the patient's alert from the web instead of by
// reply. One acknowledgement covers every dose in the alert.
router.post(`${P}/doses/:occurrenceId/acknowledge`, requirePatientAccess('view'), async (req, res) => {
  if (req.access.relation !== 'caretaker') throw new HttpError(403, 'Only caretakers acknowledge escalations');
  const occ = await loadOccurrence(req);
  if (!occ.caretakerAlert) throw new HttpError(409, 'Nothing to acknowledge');
  const { alert } = await acknowledgeAlert(occ.caretakerAlert, req.user, 'web');
  res.json({ acknowledged: alert.doses.length });
});

// ---------- Adherence & export ----------

function parseRange(req, zone) {
  const to = req.valid.query.to ? new Date(req.valid.query.to) : new Date();
  const from = req.valid.query.from
    ? new Date(req.valid.query.from)
    : DateTime.fromJSDate(to).setZone(zone).minus({ days: 30 }).startOf('day').toJSDate();
  if (to <= from) throw new HttpError(400, '"to" must be after "from"');
  if (to - from > 366 * 24 * 3600 * 1000) throw new HttpError(400, 'Range too large (max 1 year)');
  return { from, to };
}
const rangeQuery = Joi.object({
  from: Joi.date(),
  to: Joi.date(),
  format: Joi.string().valid('csv', 'pdf'),
});

router.get(`${P}/adherence`, requirePatientAccess('view'), validate({ query: rangeQuery }), async (req, res) => {
  const patient = await loadPatient(req);
  const { from, to } = parseRange(req, patient.timezone);
  res.json({
    patient: { id: patient._id, name: patient.name, timezone: patient.timezone },
    from,
    to,
    ...(await adherenceReport(patient._id, { from, to, zone: patient.timezone })),
  });
});

// Exports use the viewer's timezone, per the timezone rules.
router.get(`${P}/export`, requirePatientAccess('view'), validate({ query: rangeQuery }), async (req, res) => {
  const patient = await loadPatient(req);
  const { from, to } = parseRange(req, patient.timezone);
  const zone = req.user.timezone;
  const rows = await doseHistory(patient._id, { from, to });
  const base = `medimind-${patient.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${from.toISOString().slice(0, 10)}`;
  if (req.valid.query.format === 'pdf') {
    const report = await adherenceReport(patient._id, { from, to, zone: patient.timezone });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    historyToPdf({ patient, report, rows, from, to, zone }, res);
    return;
  }
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
  res.send(historyToCsv(rows, zone));
});

// ---------- Patient contact methods (edit-access caretakers too) ----------

router.get(`${P}/channels`, requirePatientAccess('view'), async (req, res) => {
  const patient = await loadPatient(req);
  res.json({ channels: patient.toSafeJSON().channels, capabilities: capabilities(req.access) });
});

router.post(
  `${P}/channels`,
  requirePatientAccess('editContact'),
  validate({ body: Joi.object({ kind: Joi.string().valid('email', 'phone').required(), value: Joi.string().required() }) }),
  async (req, res) => {
    const patient = await loadPatient(req);
    const channel = await addChannel(patient, req.valid.body.kind, req.valid.body.value);
    await patient.save();
    await audit(patient._id, byRequest(req), 'account', 'contact.added', `Added ${channel.kind} ${channel.value}`);
    res.status(201).json({ channelId: channel.id, channels: patient.toSafeJSON().channels });
  },
);

router.post(
  `${P}/channels/:channelId/send-code`,
  requirePatientAccess('editContact'),
  codeLimiter,
  validate({ body: Joi.object({ via: Joi.string().valid('sms', 'call').default('sms') }) }),
  async (req, res) => {
    await sendChannelCode(await loadPatient(req), req.params.channelId, req.valid.body.via);
    res.json({ sent: true });
  },
);

router.post(
  `${P}/channels/:channelId/check-code`,
  requirePatientAccess('editContact'),
  codeLimiter,
  validate({ body: Joi.object({ code: Joi.string().trim().pattern(/^\d{4,10}$/).required() }) }),
  async (req, res) => {
    const patient = await loadPatient(req);
    const { channel, replaced } = await checkChannelCode(patient, req.params.channelId, req.valid.body.code);
    await audit(patient._id, byRequest(req), 'account', replaced ? 'contact.phone_changed' : 'contact.verified',
      replaced ? `Changed phone number from ${replaced} to ${channel.value}` : `Verified ${channel.kind} ${channel.value}`);
    res.json({ channels: patient.toSafeJSON().channels });
  },
);

// ---------- Caretaker management (patient only) ----------

router.get(`${P}/caretakers`, requirePatientAccess('manageLinks'), async (req, res) => {
  const links = await PatientCaretakerLink.find({ patient: req.access.patientId, status: { $in: ['pending', 'approved'] } })
    .populate('caretaker', 'name email profileId')
    .sort({ createdAt: 1 })
    .lean();
  const linked = links.filter((l) => l.status === 'approved');
  const outgoing = links.filter((l) => l.status === 'pending' && l.initiatedBy === 'patient' && !l.awaitingConfirmation);
  res.json({
    limits: { maxTotal: MAX_CARETAKERS, maxPrimary: MAX_PRIMARY_CARETAKERS },
    counts: {
      linked: linked.length,
      primary: linked.filter((l) => l.isPrimary).length,
      outgoingPending: outgoing.length,
    },
    // Requests from caretakers, plus invites accepted from an account that
    // doesn't hold the contact the invite went to (patient must confirm).
    incoming: links
      .filter((l) => l.status === 'pending' && (l.initiatedBy === 'caretaker' || l.awaitingConfirmation) && l.caretaker)
      .map((l) => ({
        id: l._id,
        name: l.caretaker.name,
        email: l.caretaker.email,
        profileId: l.caretaker.profileId,
        confirmInvite: l.awaitingConfirmation,
        sentTo: l.awaitingConfirmation ? maskContact(l.inviteContact) : undefined,
        createdAt: l.createdAt,
      })),
    outgoing: outgoing.map((l) => ({ id: l._id, contact: maskContact(l.inviteContact), name: l.caretaker?.name, createdAt: l.createdAt })),
    linked: linked.map((l) => ({
      id: l._id,
      name: l.caretaker?.name,
      email: l.caretaker?.email,
      profileId: l.caretaker?.profileId,
      accessLevel: l.accessLevel,
      isPrimary: l.isPrimary,
      relationshipLabel: l.relationshipLabel,
    })),
  });
});

router.post(
  `${P}/caretakers`,
  requirePatientAccess('manageLinks'),
  inviteLimiter,
  validate({ body: Joi.object({ contact: Joi.string().trim().required() }) }),
  async (req, res) => {
    const link = await patientInviteCaretaker(req.user, req.valid.body.contact);
    res.status(201).json({ id: link._id });
  },
);

router.patch(
  `${P}/caretakers/:linkId`,
  requirePatientAccess('manageLinks'),
  validate({
    params: Joi.object({ patientId: objectId, linkId: objectId }),
    body: Joi.object({
      accessLevel: Joi.string().valid('read_only', 'edit'),
      isPrimary: Joi.boolean(),
      relationshipLabel: Joi.string().trim().max(40).allow(''),
    }).min(1),
  }),
  async (req, res) => {
    const link = await updateCaretakerLink(req.user, req.params.linkId, req.valid.body);
    res.json({ id: link._id, accessLevel: link.accessLevel, isPrimary: link.isPrimary, relationshipLabel: link.relationshipLabel });
  },
);

router.post(
  `${P}/caretakers/:linkId/respond`,
  requirePatientAccess('manageLinks'),
  validate({ body: Joi.object({ approve: Joi.boolean().required() }) }),
  async (req, res) => {
    const link = await respondToCaretakerLink(req.user, req.params.linkId, req.valid.body.approve);
    res.json({ status: link.status });
  },
);

router.delete(`${P}/caretakers/:linkId`, requirePatientAccess('manageLinks'), async (req, res) => {
  await removeCaretakerLink(req.user, req.params.linkId);
  res.status(204).end();
});

// ---------- Care provider management (patient only) ----------

router.get(`${P}/providers`, requirePatientAccess('manageLinks'), async (req, res) => {
  const links = await PatientProviderLink.find({ patient: req.access.patientId, status: { $in: ['pending', 'approved'] } })
    .populate('provider', 'name email providerProfile profileId')
    .lean();
  const view = (l) => ({
    id: l._id,
    name: l.provider?.name,
    practice: l.provider?.providerProfile?.practice,
    profileId: l.provider?.profileId,
    createdAt: l.createdAt,
  });
  res.json({
    incoming: links.filter((l) => l.status === 'pending' && !l.awaitingConfirmation).map(view),
    // You accepted from a different account; the provider confirms it's you.
    waiting: links.filter((l) => l.status === 'pending' && l.awaitingConfirmation).map(view),
    linked: links.filter((l) => l.status === 'approved').map(view),
  });
});

router.post(
  `${P}/providers/:linkId/respond`,
  requirePatientAccess('manageLinks'),
  validate({ body: Joi.object({ approve: Joi.boolean().required() }) }),
  async (req, res) => {
    const link = await respondToProviderLink(req.user, req.params.linkId, req.valid.body.approve);
    res.json({ status: link.status });
  },
);

router.delete(`${P}/providers/:linkId`, requirePatientAccess('manageLinks'), async (req, res) => {
  await removeProviderLink(req.user, req.params.linkId);
  res.status(204).end();
});

// ---------- Activity trail (patient only) ----------

const ACTIVITY_TYPES = ['all', 'doses', 'medications', 'sharing', 'account', 'messages', 'views'];
const MESSAGE_WORDS = {
  reminder: 'Reminder',
  escalation: 'Missed-dose alert',
  escalation_update: 'Update',
  refill: 'Refill reminder',
  provider_alert: 'Care provider alert',
};

router.get(
  `${P}/activity`,
  requirePatientAccess('manageLinks'),
  validate({
    query: Joi.object({
      type: Joi.string().valid(...ACTIVITY_TYPES).default('all'),
      before: Joi.date(),
      limit: Joi.number().integer().min(1).max(100).default(40),
    }),
  }),
  async (req, res) => {
    const { type, limit } = req.valid.query;
    const before = req.valid.query.before || new Date(Date.now() + 1000);
    const pid = req.access.patientId;
    const items = [];

    if (!['messages', 'views'].includes(type)) {
      const events = await AuditEvent.find({ patient: pid, at: { $lt: before }, ...(type !== 'all' ? { category: type } : {}) })
        .populate('actor', 'name')
        .sort({ at: -1 })
        .limit(limit)
        .lean();
      for (const e of events) {
        items.push({
          id: e._id,
          type: e.category,
          action: e.action,
          at: e.at,
          summary: e.summary,
          actor: e.actor ? { name: e.actor.name, relation: e.actorRelation, isYou: e.actor._id.equals(req.user._id) } : { relation: 'system' },
          details: e.details?.channel ? { channel: e.details.channel } : undefined,
        });
      }
    }

    if (type === 'all' || type === 'messages') {
      const logs = await MessageLog.find({ patient: pid, createdAt: { $lt: before } })
        .populate('recipient', 'name')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();
      for (const m of logs) {
        const toYou = m.recipient?._id?.equals(pid);
        items.push({
          id: m._id,
          type: 'messages',
          action: `message.${m.kind}`,
          at: m.createdAt,
          summary: `${MESSAGE_WORDS[m.kind] || 'Message'} ${m.channel === 'voice' ? 'call' : 'text'} to ${toYou ? 'you' : m.recipient?.name || m.to}`,
          actor: { relation: 'system' },
          message: { channel: m.channel, status: m.status, errorCode: m.errorCode, body: m.body, to: m.to, attempts: m.attempts },
        });
      }
    }

    // Replies by text, and what MediMind made of them.
    if (type === 'all' || type === 'messages') {
      const inbound = await InboundMessage.find({ patient: pid, receivedAt: { $lt: before } })
        .populate('user', 'name')
        .sort({ receivedAt: -1 })
        .limit(limit)
        .lean();
      for (const m of inbound) {
        const fromPatient = m.user?._id?.equals(pid);
        items.push({
          id: m._id,
          type: 'messages',
          action: 'message.reply',
          at: m.receivedAt,
          summary: `Text reply from ${fromPatient && req.user._id.equals(pid) ? 'you' : m.user?.name || m.from}`,
          actor: m.user
            ? { name: m.user.name, relation: fromPatient ? 'self' : 'caretaker', isYou: m.user._id.equals(req.user._id) }
            : { relation: 'system' },
          message: { channel: 'sms', direction: 'in', body: m.body, reply: m.reply, status: 'received', to: m.from },
        });
      }
    }

    // Views by other people (never your own), one row per person per hour.
    if (type === 'all' || type === 'views') {
      const views = await AccessLog.aggregate([
        { $match: { patient: pid, relation: { $ne: 'self' }, method: 'GET', at: { $lt: before } } },
        {
          $group: {
            _id: { actor: '$actor', hour: { $dateTrunc: { date: '$at', unit: 'hour' } } },
            first: { $min: '$at' },
            last: { $max: '$at' },
            count: { $sum: 1 },
            relation: { $first: '$relation' },
          },
        },
        { $sort: { last: -1 } },
        { $limit: limit },
        { $lookup: { from: 'users', localField: '_id.actor', foreignField: '_id', as: 'actor', pipeline: [{ $project: { name: 1 } }] } },
      ]);
      for (const v of views) {
        const name = v.actor[0]?.name || 'Someone';
        items.push({
          id: `${v._id.actor}:${v._id.hour.toISOString()}`,
          type: 'views',
          action: 'record.viewed',
          at: v.last,
          summary: `${name} viewed your information`,
          actor: { name, relation: v.relation },
          view: { first: v.first, last: v.last, requests: v.count },
        });
      }
    }

    items.sort((a, b) => new Date(b.at) - new Date(a.at));
    const page = items.slice(0, limit);
    res.json({
      items: page,
      nextBefore: items.length > limit ? page[page.length - 1].at : null,
    });
  },
);

export default router;
