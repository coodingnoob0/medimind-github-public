import { Medication, PatientCaretakerLink, User } from '../models/index.js';
import { OPEN_STATES } from '../models/DoseOccurrence.js';
import { queueMessage } from './outbound.js';
import { deliverableChannels } from '../utils/channels.js';
import { quietHoursEnd } from '../utils/time.js';
import { refillSms } from './scheduler/messages.js';
import { TIMING, SNOOZE_MINUTES, MAX_SNOOZES, LATE_CONFIRM_WINDOW } from './scheduler/timing.js';
import { HttpError } from '../utils/httpError.js';
import { audit } from './audit.js';
import { notify } from './notify.js';
import { changeDose } from './doseWrites.js';
import { onDosesConfirmed, onDosesUnconfirmed } from './caretakerAlerts.js';

// Dose actions shared by SMS replies, call keypresses and the web UI. Each
// one is a conditional write (doseWrites.js), runs its side effects only if
// its own write succeeded, and is written to the patient's activity trail.
// They return { before, after, changed }.

const CHANNEL_WORDS = { sms: 'by text reply', voice: 'by phone keypress', web: 'in the app' };

// "Metformin 500 mg (Sep 30, 8:00 AM dose)". The date/time is the
// patient's own wall-clock time, which is what the patient reads.
export async function doseLabel(occ) {
  const med = occ.medication?.name ? occ.medication : await Medication.findById(occ.medication).select('name strength').lean();
  const [h, m] = occ.localTime.split(':').map(Number);
  const time = `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  const date = new Date(`${occ.localDate}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${[med?.name, med?.strength].filter(Boolean).join(' ')} (${date}, ${time} dose)`;
}

// How the actor relates to the patient, for the audit trail.
async function relationOf(actorId, patientId) {
  if (!actorId || String(actorId) === String(patientId)) return 'self';
  const caretaker = await PatientCaretakerLink.exists({ patient: patientId, caretaker: actorId, status: 'approved' });
  return caretaker ? 'caretaker' : 'provider';
}

async function auditDose(occ, actorId, action, verb, channel, extra) {
  await audit(
    occ.patient,
    { actor: actorId, relation: await relationOf(actorId, occ.patient) },
    'doses',
    action,
    `${verb} ${await doseLabel(occ)}${channel ? ` ${CHANNEL_WORDS[channel]}` : ''}`,
    { occurrence: occ._id, channel, ...extra },
  );
}

// Doses written before lateUntil existed fall back to the flat 12 hours.
export const lateUntilOf = (occ) => occ.lateUntil || new Date(occ.scheduledTime.getTime() + LATE_CONFIRM_WINDOW);

// Why a dose can't be confirmed now, or null if it can.
export function confirmBlocker(occ, now = new Date()) {
  if (![...OPEN_STATES, 'missed', 'delivery_failed'].includes(occ.state)) return `Dose is already ${occ.state}`;
  if (occ.state === 'scheduled' && occ.scheduledTime > new Date(now.getTime() + 60 * 60 * 1000)) return 'Too early to confirm this dose';
  if (['missed', 'delivery_failed'].includes(occ.state) && now > lateUntilOf(occ)) return 'Too late to confirm this dose';
  return null;
}

export async function confirmDose(id, { actorId, channel, now = new Date() }) {
  const r = await changeDose(id, (doc) => {
    const why = confirmBlocker(doc, now);
    if (why) throw new HttpError(409, why);
    return {
      state: 'confirmed',
      late: doc.state === 'missed',
      confirmedAt: now,
      confirmedBy: actorId,
      confirmationChannel: channel,
      nextActionAt: null,
      ...(doc.caretakerAlert ? { 'escalation.status': 'resolved' } : {}),
    };
  });
  await auditDose(r.after, actorId, 'dose.confirmed', r.after.late ? 'Marked late as taken:' : 'Marked as taken:', channel);
  await decrementSupply(r.after.medication, now);
  if (r.after.caretakerAlert) await onDosesConfirmed([r.after], now);
  return r;
}

export async function skipDose(id, { actorId, channel = 'web', now = new Date() }) {
  const r = await changeDose(id, (doc) => {
    if (!OPEN_STATES.includes(doc.state)) throw new HttpError(409, `Dose is already ${doc.state}`);
    return { state: 'skipped', confirmedBy: actorId, confirmedAt: now, confirmationChannel: channel, nextActionAt: null };
  });
  await auditDose(r.after, actorId, 'dose.skipped', 'Skipped', channel);
  return r;
}

// "Not taken", answered by text or call. A dose still open is skipped; a
// dose already missed (or never delivered) keeps its state and records the
// patient's answer. The caretaker alert carries on either way.
export async function reportNotTaken(id, { actorId, channel, now = new Date() }) {
  const r = await changeDose(id, (doc) => {
    if (OPEN_STATES.includes(doc.state)) {
      return { state: 'skipped', confirmedBy: actorId, confirmedAt: now, confirmationChannel: channel, nextActionAt: null };
    }
    if (['missed', 'delivery_failed'].includes(doc.state)) return doc.patientReport === 'not_taken' ? null : { patientReport: 'not_taken' };
    throw new HttpError(409, `Dose is already ${doc.state}`);
  });
  if (r.changed) {
    if (r.after.state === 'skipped') await auditDose(r.after, actorId, 'dose.skipped', 'Skipped', channel);
    else await auditDose(r.after, actorId, 'dose.not_taken', 'Said not taken:', channel);
  }
  return r;
}

export async function snoozeDose(id, { actorId, channel = 'web', now = new Date() }) {
  const r = await changeDose(id, (doc) => {
    if (doc.state !== 'reminded') throw new HttpError(409, 'A dose can be snoozed once its reminder has gone out');
    if (doc.snoozeCount >= MAX_SNOOZES) throw new HttpError(409, `Snooze limit reached (${MAX_SNOOZES})`);
    const until = new Date(now.getTime() + SNOOZE_MINUTES * 60 * 1000);
    const afterSnooze = TIMING[doc.urgency].afterSnooze;
    return {
      state: 'snoozed',
      snoozeCount: doc.snoozeCount + 1,
      snoozedUntil: until,
      snoozeReminderSent: false,
      deadlineAt: new Date(Math.max(doc.deadlineAt?.getTime() || 0, until.getTime() + afterSnooze)),
      nextActionAt: until,
    };
  });
  await auditDose(r.after, actorId || r.after.patient, 'dose.snoozed', `Snoozed ${Math.round(SNOOZE_MINUTES)} min:`, channel);
  return r;
}

// UNDO for one dose: puts back the state saved before an answer, only if
// nobody changed the dose since (its version is still the one the answer
// left). Returns the restored dose, or null if it was left alone.
export async function restoreDose(entry, { actorId, now = new Date() }) {
  let r;
  try {
    r = await changeDose(entry.dose, (doc) => {
      if ((doc.version || 0) !== entry.after.version) return null;
      const set = { ...entry.before };
      if (doc.caretakerAlert && entry.action === 'confirm') {
        set['escalation.status'] = entry.before.escalationStatus || 'active';
      }
      delete set.escalationStatus;
      return set;
    });
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
  if (!r.changed) return null;
  await auditDose(r.after, actorId, 'dose.undone', 'Undid the last text or call answer for', null);
  if (entry.action === 'confirm') {
    await restoreSupply(r.after.medication);
    if (r.after.caretakerAlert) await onDosesUnconfirmed([r.after], now);
  }
  return r.after;
}

// Route-facing wrappers: return the updated dose.
export const confirmOccurrence = async (occ, actorId, channel, now) => (await confirmDose(occ._id, { actorId, channel, now })).after;
export const skipOccurrence = async (occ, actorId, now, channel = 'web') => (await skipDose(occ._id, { actorId, channel, now })).after;
export const snoozeOccurrence = async (occ, now, { actorId, channel } = {}) =>
  (await snoozeDose(occ._id, { actorId: actorId || occ.patient, channel: channel || 'web', now })).after;

// Supply tracking + one refill reminder per crossing of the threshold.
// Refill texts respect the patient's quiet hours; the in-app notice is
// immediate.
async function decrementSupply(medicationId, now) {
  const med = await Medication.findById(medicationId);
  if (!med || med.supply?.quantityOnHand == null) return;
  med.supply.quantityOnHand = Math.max(0, med.supply.quantityOnHand - (med.supply.unitsPerDose ?? 1));
  const due = med.refillThreshold != null && med.supply.quantityOnHand <= med.refillThreshold && !med.refillNotifiedAt;
  if (due) med.refillNotifiedAt = now;
  await med.save();
  if (!due) return;

  const patient = await User.findById(med.patient);
  await notify(patient._id, {
    kind: 'refill_low',
    title: `Running low on ${med.name}`,
    body: `${med.supply.quantityOnHand} left. Time to arrange a refill.`,
    link: `/me/medications/${med.id}`,
    patient: patient._id,
    dedupKey: `refill:${med.id}:${now.toISOString()}`,
  });
  const sendAt = quietHoursEnd(now, patient.quietHours, patient.timezone) || now;
  for (const ch of deliverableChannels(patient, 'reminder')) {
    await queueMessage({
      kind: 'refill',
      patient: patient._id,
      tier: 'refill',
      dedupKey: `refill:${med.id}:${now.toISOString().slice(0, 10)}:${ch.value}`,
      channel: 'sms',
      recipient: patient._id,
      to: ch.value,
      body: refillSms({ medication: med }),
      nextAttemptAt: sendAt,
    });
  }
}

async function restoreSupply(medicationId) {
  const med = await Medication.findById(medicationId);
  if (!med || med.supply?.quantityOnHand == null) return;
  med.supply.quantityOnHand += med.supply.unitsPerDose ?? 1;
  await med.save();
}
