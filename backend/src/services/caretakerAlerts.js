import { CaretakerAlert, DoseOccurrence, MessageLog, Notification, PatientCaretakerLink, Prompt, User } from '../models/index.js';
import { queueMessage } from './outbound.js';
import { deliverableChannels } from '../utils/channels.js';
import { HttpError } from '../utils/httpError.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.js';
import { notify, caretakersOf, patientPath } from './notify.js';
import { createPrompt } from './prompts.js';
import { ESCALATION_STEP, UNDO_WINDOW } from './scheduler/timing.js';
import { escalationSms, escalationVoice, alsoMissedSms, handledSms, escalationResolvedSms } from './scheduler/messages.js';

// Caretaker alerts: one open alert per patient collects its missed doses
// and runs the ladder (all primary caretakers by SMS, then by call, then
// the secondary caretaker). A new miss while an alert is open is added to
// it and announced to everyone already notified, instead of starting a
// second ladder. See docs/reminder-workflow-spec.md, "Caretaker alerts".
//
// Each dose keeps a summary in `escalation` (status, who acknowledged),
// mirrored from its alert, because dashboards read it per dose.

const LOCK_MS = 60 * 1000;
const FAR_FUTURE = () => new Date(Date.now() + 14 * 24 * 3600 * 1000);
const DOSE_STATUS = { open: 'active', acknowledged: 'acknowledged', resolved: 'resolved', exhausted: 'exhausted' };
const firstName = (name) => String(name || '').split(' ')[0];

// Tiers: all primary caretakers together, then the non-primary caretaker.
// If nobody is primary, the non-primary tier goes first.
export async function caretakerTiers(patientId) {
  const links = await PatientCaretakerLink.find({ patient: patientId, status: 'approved' }).populate('caretaker');
  const usable = links.filter((l) => l.caretaker && l.caretaker.accountStatus === 'active');
  const primary = usable.filter((l) => l.isPrimary).map((l) => l.caretaker);
  const secondary = usable.filter((l) => !l.isPrimary).map((l) => l.caretaker);
  return [primary, secondary].filter((tier) => tier.length);
}

async function doseItems(ids, states = ['missed']) {
  const doses = await DoseOccurrence.find({ _id: { $in: ids }, state: { $in: states } })
    .populate('medication', 'name strength textLabel')
    .sort({ scheduledTime: 1 });
  return doses.map((d) => ({ dose: d, med: d.medication, scheduledTime: d.scheduledTime }));
}

async function mirror(alert, ids = alert.doses) {
  await DoseOccurrence.updateMany(
    { _id: { $in: ids }, state: 'missed' },
    {
      $set: {
        caretakerAlert: alert._id,
        'escalation.status': DOSE_STATUS[alert.status],
        'escalation.step': alert.step,
        'escalation.notified': alert.notified,
        'escalation.acknowledgedAt': alert.acknowledgedAt ?? null,
        'escalation.acknowledgedBy': alert.acknowledgedBy ?? null,
      },
      $inc: { version: 1 },
    },
  );
}

async function alertPrompt(log, caretaker, alert) {
  if (!log || log.channel !== 'sms') return;
  await createPrompt({
    user: caretaker._id,
    to: log.to,
    vocabulary: 'alert',
    kind: 'alert',
    patient: alert.patient,
    caretakerAlert: alert._id,
    message: log._id,
    text: log.body,
    expiresAt: FAR_FUTURE(),
  });
}

// Doses just marked missed. Returns the alert they joined, or null when the
// patient has no caretaker to alert.
export async function addMissedDoses(patient, doses, now = new Date()) {
  if (!doses.length || !(await caretakerTiers(patient._id)).length) return null;
  const ids = doses.map((d) => d._id);
  const critical = doses.some((d) => d.urgency === 'critical');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const open = await CaretakerAlert.findOne({ patient: patient._id, status: 'open' });
    if (open) {
      const alert = await CaretakerAlert.findOneAndUpdate(
        { _id: open._id, status: 'open' },
        { $addToSet: { doses: { $each: ids } }, ...(critical ? { $set: { urgency: 'critical' } } : {}), $inc: { version: 1 } },
        { returnDocument: 'after' },
      );
      if (!alert) continue;
      await mirror(alert, ids);
      await announceAlsoMissed(alert, patient, ids);
      return alert;
    }
    try {
      const alert = await CaretakerAlert.create({
        patient: patient._id,
        doses: ids,
        urgency: critical ? 'critical' : 'standard',
        nextActionAt: now,
      });
      await mirror(alert, ids);
      await processAlert(alert._id, now);
      return CaretakerAlert.findById(alert._id);
    } catch (err) {
      // Another miss for this patient opened an alert at the same moment.
      if (err.code !== 11000) throw err;
    }
  }
  logger.error('Could not attach missed doses to a caretaker alert', { patient: String(patient._id) });
  return null;
}

async function announceAlsoMissed(alert, patient, ids) {
  const items = await doseItems(ids);
  if (!items.length) return;
  const caretakers = await User.find({ _id: { $in: alert.notified } });
  for (const caretaker of caretakers) {
    for (const phone of deliverableChannels(caretaker, 'escalation_sms')) {
      const { log } = await queueMessage({
        kind: 'escalation_update',
        patient: patient._id,
        caretakerAlert: alert._id,
        tier: 'also_missed',
        dedupKey: `also:${alert.id}:${ids.map(String).sort().join(',')}:${phone.value}`,
        channel: 'sms',
        recipient: caretaker._id,
        to: phone.value,
        body: alsoMissedSms({ patient, caretaker, items }),
      });
      await alertPrompt(log, caretaker, alert);
    }
  }
}

// Runs every alert whose next ladder step is due (called from the
// process-doses job).
export async function processDueAlerts(now = new Date()) {
  let processed = 0;
  for (let i = 0; i < 100; i += 1) {
    const due = await CaretakerAlert.findOne({
      status: 'open',
      nextActionAt: { $lte: now },
      $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
    }).select('_id');
    if (!due) break;
    if (await processAlert(due._id, now)) processed += 1;
  }
  return processed;
}

// Claims one alert and runs its next ladder step. The save is conditional
// on the alert's version, so an acknowledgement that lands mid-step wins.
async function processAlert(alertId, now) {
  const alert = await CaretakerAlert.findOneAndUpdate(
    { _id: alertId, status: 'open', $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
    { returnDocument: 'after' },
  );
  if (!alert) return false;
  try {
    const patient = await User.findById(alert.patient);
    const items = patient ? await doseItems(alert.doses) : [];
    if (!items.length) {
      alert.status = 'resolved';
      alert.nextActionAt = null;
    } else {
      await runLadderStep(alert, patient, items, now);
    }
    const saved = await CaretakerAlert.findOneAndUpdate(
      { _id: alert._id, version: alert.version, status: 'open' },
      {
        $set: { status: alert.status, step: alert.step, nextActionAt: alert.nextActionAt, notified: alert.notified, lockedUntil: null },
        $inc: { version: 1 },
      },
      { returnDocument: 'after' },
    );
    if (saved) await mirror(saved);
  } catch (err) {
    logger.error('Caretaker alert step failed', { alert: String(alertId), error: err.message, stack: err.stack });
  }
  return true;
}

// Each tier gets SMS, then voice ESCALATION_STEP later, then the next tier.
// Escalations override quiet hours: that's the point of an escalation.
// Steps with nobody reachable are skipped immediately.
async function runLadderStep(alert, patient, items, now) {
  const tiers = await caretakerTiers(patient._id);
  const totalSteps = tiers.length * 2;
  const critical = alert.urgency === 'critical';
  while (alert.step < totalSteps) {
    const step = alert.step;
    const tier = tiers[Math.floor(step / 2)];
    const channel = step % 2 === 0 ? 'sms' : 'voice';
    alert.step += 1;
    let queued = 0;
    for (const caretaker of tier) {
      const phones = deliverableChannels(caretaker, channel === 'sms' ? 'escalation_sms' : 'escalation_voice');
      for (const phone of phones) {
        const args = { patient, caretaker, items, critical };
        const { log } = await queueMessage({
          kind: 'escalation',
          patient: patient._id,
          caretakerAlert: alert._id,
          tier: `escalation_${step + 1}`,
          dedupKey: `alert:${alert.id}:${step + 1}:${channel}:${phone.value}`,
          channel,
          recipient: caretaker._id,
          to: phone.value,
          body: channel === 'sms' ? escalationSms(args) : escalationVoice(args),
          gather: channel === 'voice' ? 'escalation_ack' : 'none',
        });
        await alertPrompt(log, caretaker, alert);
        queued += 1;
      }
      if (phones.length && !alert.notified.some((id) => id.equals(caretaker._id))) alert.notified.push(caretaker._id);
    }
    if (queued) {
      alert.nextActionAt = new Date(now.getTime() + ESCALATION_STEP);
      return;
    }
  }
  alert.status = 'exhausted';
  alert.nextActionAt = null;
}

// A caretaker says they're handling it: the ladder stops and everyone else
// who was alerted is told.
export async function acknowledgeAlert(alertId, actor, channel = 'web', now = new Date()) {
  const alert = await CaretakerAlert.findOneAndUpdate(
    { _id: alertId, status: { $in: ['open', 'exhausted'] } },
    { $set: { status: 'acknowledged', acknowledgedAt: now, acknowledgedBy: actor._id, nextActionAt: null }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  );
  if (!alert) throw new HttpError(409, 'This alert has already been handled');
  await mirror(alert);
  await Prompt.updateMany({ caretakerAlert: alert._id, answeredAt: null, closedAt: null }, { $set: { closedAt: now } });

  const patient = await User.findById(alert.patient);
  const items = await doseItems(alert.doses);
  const what = items.map((i) => [i.med?.name, i.med?.strength].filter(Boolean).join(' ')).join(', ') || 'a missed dose';
  await audit(patient._id, { actor, relation: 'caretaker' }, 'doses', 'escalation.acknowledged',
    `Acknowledged the missed-dose alert for ${what}`, { channel });

  const others = (await caretakersOf(patient._id)).filter((id) => !id.equals(actor._id));
  await notify(others, {
    kind: 'alert_handled',
    title: `${firstName(actor.name)} is handling ${firstName(patient.name)}'s missed dose`,
    body: 'No action needed.',
    link: (u) => patientPath(u, patient._id),
    patient: patient._id,
    dedupKey: `handled:${alert.id}`,
  });
  const alerted = await User.find({ _id: { $in: alert.notified.filter((id) => !id.equals(actor._id)) } });
  for (const caretaker of alerted) {
    for (const phone of deliverableChannels(caretaker, 'escalation_sms')) {
      await queueMessage({
        kind: 'escalation_update',
        patient: patient._id,
        caretakerAlert: alert._id,
        tier: 'handled',
        dedupKey: `handled:${alert.id}:${phone.value}`,
        channel: 'sms',
        recipient: caretaker._id,
        to: phone.value,
        body: handledSms({ patient, acknowledger: actor }),
      });
    }
  }
  return { alert, patient, othersTold: alerted.length + others.length > 0 };
}

// The patient confirmed (late) doses that were part of an alert. Caretakers
// who were alerted are told in the app; once every dose in the alert is
// confirmed, the alert is resolved and they're texted, after the patient's
// UNDO window so an undone confirmation is never announced.
export async function onDosesConfirmed(doses, now = new Date()) {
  const byAlert = new Map();
  for (const d of doses) if (d.caretakerAlert) byAlert.set(String(d.caretakerAlert), d);
  for (const [alertId, dose] of byAlert) {
    const alert = await CaretakerAlert.findById(alertId);
    if (!alert) continue;
    const patient = await User.findById(alert.patient);
    await notify(alert.notified, {
      kind: 'dose_confirmed_late',
      title: `${firstName(patient.name)} has now taken the missed dose`,
      body: 'No action needed.',
      link: (u) => patientPath(u, patient._id),
      patient: patient._id,
      data: { at: dose.scheduledTime, dose: String(dose._id) },
      dedupKey: `late:${dose._id}`,
    });
    const stillMissed = await DoseOccurrence.countDocuments({ _id: { $in: alert.doses }, state: 'missed' });
    if (stillMissed || alert.status === 'resolved') continue;
    const resolved = await CaretakerAlert.findOneAndUpdate(
      { _id: alert._id, version: alert.version },
      { $set: { status: 'resolved', resolvedAt: now, resolvedFrom: alert.status, nextActionAt: null }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (!resolved) continue;
    const caretakers = await User.find({ _id: { $in: alert.notified } });
    for (const caretaker of caretakers) {
      for (const phone of deliverableChannels(caretaker, 'escalation_sms')) {
        await queueMessage({
          kind: 'escalation_update',
          patient: patient._id,
          caretakerAlert: alert._id,
          tier: 'resolved',
          dedupKey: `resolved:${alert.id}:${resolved.version}:${phone.value}`,
          channel: 'sms',
          recipient: caretaker._id,
          to: phone.value,
          body: escalationResolvedSms({ patient, count: alert.doses.length }),
          nextAttemptAt: new Date(now.getTime() + UNDO_WINDOW),
        });
      }
    }
    await Prompt.updateMany({ caretakerAlert: alert._id, answeredAt: null, closedAt: null }, { $set: { closedAt: now } });
  }
}

// UNDO of a late confirmation: the dose is missed again. A resolved alert
// goes back to where it was, its pending "confirmed now" texts are
// cancelled, and the in-app "taken after all" notices are withdrawn.
export async function onDosesUnconfirmed(doses, now = new Date()) {
  for (const dose of doses) {
    await Notification.deleteMany({ kind: 'dose_confirmed_late', dedupKey: { $regex: `^late:${dose._id}:` } });
    const alert = await CaretakerAlert.findById(dose.caretakerAlert);
    if (!alert || alert.status !== 'resolved') continue;
    const back = alert.resolvedFrom || (alert.acknowledgedAt ? 'acknowledged' : 'open');
    try {
      const reopened = await CaretakerAlert.findOneAndUpdate(
        { _id: alert._id, version: alert.version },
        { $set: { status: back, resolvedAt: null, nextActionAt: back === 'open' ? now : null }, $inc: { version: 1 } },
        { returnDocument: 'after' },
      );
      if (reopened) await mirror(reopened);
    } catch (err) {
      // A newer alert is already open for this patient; leave this one closed.
      if (err.code !== 11000) throw err;
    }
    await MessageLog.updateMany(
      { caretakerAlert: alert._id, tier: 'resolved', status: 'queued' },
      { $set: { status: 'canceled' }, $push: { statusHistory: { status: 'canceled', source: 'worker' } } },
    );
  }
}
