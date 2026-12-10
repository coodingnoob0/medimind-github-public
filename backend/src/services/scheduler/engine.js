import { DoseOccurrence, InboundMessage, Medication, MessageLog, Prompt, User } from '../../models/index.js';
import { REACHED_STATUSES } from '../../models/MessageLog.js';
import { deliverableChannels } from '../../utils/channels.js';
import { localToUtc } from '../../utils/time.js';
import { logger } from '../../utils/logger.js';
import { queueMessage } from '../outbound.js';
import { raiseOpsAlert } from '../ops.js';
import { audit } from '../audit.js';
import { notify, caretakersOf, patientPath } from '../notify.js';
import { doseLabel, lateUntilOf } from '../doses.js';
import { versionFilter } from '../doseWrites.js';
import { addMissedDoses, processDueAlerts } from '../caretakerAlerts.js';
import { createPrompt, closeOlderGroupPrompts, openQuestionsFilter } from '../prompts.js';
import { planGroups, groupKeyOf } from './grouping.js';
import { TIMING, STALE_AFTER, GROUP_WINDOW, HOLD_MAX } from './timing.js';
import { patientReminderSms, reminderCallMenu } from './messages.js';

// The dose state machine. Runs on a short tick (Agenda job "process-doses"):
// every occurrence whose nextActionAt has passed is claimed with a short
// lock, advanced one step, and given a new nextActionAt. All state lives in
// DoseOccurrence, so a restart loses nothing.
//
// When a dose's first reminder is due, it forms a reminder group with the
// patient's other doses close by (grouping.js). Open doses in the same
// group and state move together and share messages. Saves are conditional
// on each dose's version: a dose a reply or the app changed mid-step is
// left alone, and only doses actually written get the step's side effects
// (missed notices, caretaker alerts). Caretaker alerts run separately
// (caretakerAlerts.js) and are advanced by the same job.
//
// Full description: docs/reminder-workflow-spec.md

const LOCK_MS = 60 * 1000;
const BATCH = 100;
const OPEN = ['scheduled', 'reminded', 'snoozed'];
const byTime = (a, b) => a.scheduledTime - b.scheduledTime || String(a._id).localeCompare(String(b._id));

export async function processDueOccurrences(now = new Date()) {
  let processed = 0;
  for (let i = 0; i < BATCH; i += 1) {
    const lead = await DoseOccurrence.findOneAndUpdate(
      {
        nextActionAt: { $lte: now },
        $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
      },
      { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
      { sort: { nextActionAt: 1 }, returnDocument: 'after' },
    );
    if (!lead) break;
    try {
      await advance(lead, now);
    } catch (err) {
      logger.error('Dose engine step failed', { occurrence: lead.occurrenceId, error: err.message, stack: err.stack });
      // Leave the lock to expire so the step is retried on a later tick.
      continue;
    }
    processed += 1;
  }
  await processDueAlerts(now);
  return processed;
}

// The patient's other not-yet-started doses that share this dose's first
// reminder get its group key, time and lock.
async function formGroup(lead, now) {
  const candidates = await DoseOccurrence.find({
    patient: lead.patient,
    state: 'scheduled',
    groupKey: null,
    _id: { $ne: lead._id },
    scheduledTime: { $gte: lead.scheduledTime, $lte: new Date(lead.scheduledTime.getTime() + GROUP_WINDOW) },
    $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
  });
  const group = planGroups([lead, ...candidates]).find((g) => g.includes(lead));
  lead.groupKey = groupKeyOf(group[0]);
  lead.groupTime = group[0].scheduledTime;
  for (const d of group) {
    if (d === lead) continue;
    await DoseOccurrence.updateOne(
      { _id: d._id, ...versionFilter(d.version), state: 'scheduled', groupKey: null },
      {
        $set: { groupKey: lead.groupKey, groupTime: lead.groupTime, lockedUntil: lead.lockedUntil, nextActionAt: lead.nextActionAt },
        $inc: { version: 1 },
      },
    );
  }
}

async function loadSlot(lead, now) {
  if (!lead.groupKey) return [lead];
  const siblings = await DoseOccurrence.find({
    groupKey: lead.groupKey,
    state: lead.state,
    _id: { $ne: lead._id },
    $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }, { lockedUntil: lead.lockedUntil }],
  });
  if (siblings.length) {
    await DoseOccurrence.updateMany(
      { _id: { $in: siblings.map((s) => s._id) } },
      { $set: { lockedUntil: lead.lockedUntil } },
    );
  }
  return [lead, ...siblings];
}

// Applies the lead's engine fields to every dose in the slot that nobody
// changed since it was read, and releases the locks. Returns the doses
// actually written.
async function saveSlot(slot) {
  const [lead] = slot;
  const shared = Object.fromEntries(
    Object.entries({
      state: lead.state,
      groupKey: lead.groupKey,
      groupTime: lead.groupTime,
      nextActionAt: lead.nextActionAt ?? null,
      remindersSent: lead.remindersSent,
      followUpSent: lead.followUpSent,
      snoozeReminderSent: lead.snoozeReminderSent,
      deadlineAt: lead.deadlineAt,
      missedAt: lead.missedAt,
      deliveryFailureReason: lead.deliveryFailureReason,
      lockedUntil: null,
    }).filter(([, v]) => v !== undefined),
  );
  const written = [];
  for (const d of slot) {
    const res = await DoseOccurrence.updateOne(
      { _id: d._id, ...versionFilter(d.version) },
      { $set: { ...shared, scheduledTime: d.scheduledTime }, $inc: { version: 1 } },
    );
    if (res.modifiedCount) written.push(d);
  }
  return written;
}

async function advance(lead, now) {
  const patient = await User.findById(lead.patient);
  if (patient && lead.state === 'scheduled' && !lead.groupKey) {
    // Recompute the UTC fire time fresh (DST, timezone changes).
    const fresh = localToUtc(lead.localDate, lead.localTime, patient.timezone);
    if (fresh.getTime() !== lead.scheduledTime.getTime()) {
      lead.scheduledTime = fresh;
      if (fresh > now) {
        lead.nextActionAt = fresh;
        return saveSlot([lead]);
      }
    }
    await formGroup(lead, now);
  }

  const slot = await loadSlot(lead, now);
  const meds = await Medication.find({ _id: { $in: slot.map((o) => o.medication) } });
  const activeMeds = meds.filter((m) => m.status === 'active' && m.scheduleType === 'scheduled');

  if (!patient || (!activeMeds.length && OPEN.includes(lead.state))) {
    lead.state = 'cancelled';
    lead.nextActionAt = null;
    return saveSlot(slot);
  }

  // Critical if any dose in the slot is critical.
  const urgency = slot.some((o) => o.urgency === 'critical') ? 'critical' : 'standard';
  const t = TIMING[urgency];
  const groupTime = lead.groupTime || [...slot].sort(byTime)[0].scheduledTime;
  const ctx = { slot, patient, meds: activeMeds, urgency, now, groupTime };

  switch (lead.state) {
    case 'scheduled': {
      // The deadline counts from the group's latest dose: grouping never
      // makes a dose late.
      const latest = Math.max(...slot.map((d) => d.scheduledTime.getTime()));
      lead.deadlineAt = new Date(latest + t.missedAfter);
      if (now - groupTime > STALE_AFTER) {
        // The engine didn't run in time (outage). A system fault, not a miss.
        return failDelivery(ctx, 'not_sent');
      }
      const channel = patient.reminderPreferences?.first || 'sms';
      if (await held(ctx, channel, groupTime)) {
        lead.nextActionAt = ctx.holdUntil;
        return saveSlot(slot);
      }
      if (!(await sendPatientReminder(ctx, 'reminder_1', channel, false))) return failDelivery(ctx, 'no_channel');
      lead.state = 'reminded';
      lead.remindersSent = 1;
      lead.nextActionAt = new Date(Math.min(groupTime.getTime() + t.followUpAfter, lead.deadlineAt.getTime()));
      return saveSlot(slot);
    }

    case 'reminded': {
      if (now >= lead.deadlineAt) return resolveDeadline(ctx);
      const followUpAt = new Date(groupTime.getTime() + t.followUpAfter);
      if (!lead.followUpSent && now >= followUpAt) {
        const channel = patient.reminderPreferences?.followUp || 'voice';
        if (await held(ctx, channel, followUpAt)) {
          lead.nextActionAt = new Date(Math.min(ctx.holdUntil.getTime(), lead.deadlineAt.getTime()));
          return saveSlot(slot);
        }
        await sendPatientReminder(ctx, 'reminder_2', channel, true);
        lead.followUpSent = true;
        lead.remindersSent += 1;
      }
      lead.nextActionAt = lead.followUpSent ? lead.deadlineAt : new Date(Math.min(followUpAt, lead.deadlineAt));
      return saveSlot(slot);
    }

    case 'snoozed': {
      if (now >= lead.snoozedUntil && !lead.snoozeReminderSent) {
        const channel = patient.reminderPreferences?.first || 'sms';
        if (await held(ctx, channel, lead.snoozedUntil)) {
          lead.nextActionAt = new Date(Math.min(ctx.holdUntil.getTime(), lead.deadlineAt.getTime()));
          return saveSlot(slot);
        }
        await sendPatientReminder(ctx, `snooze_${lead.snoozeCount}`, channel, true);
        lead.snoozeReminderSent = true;
        lead.remindersSent += 1;
        lead.state = 'reminded';
        lead.followUpSent = true; // no second follow-up after a snooze
      }
      lead.nextActionAt = now >= lead.snoozedUntil ? lead.deadlineAt : lead.snoozedUntil;
      return saveSlot(slot);
    }

    case 'missed': {
      // Doses missed before caretaker alerts existed: move their ladder
      // over to an alert.
      lead.nextActionAt = null;
      const legacy = lead.escalation?.status === 'active' && !lead.caretakerAlert;
      const written = await saveSlot(slot);
      if (legacy && written.length) await addMissedDoses(patient, written, now);
      return written;
    }

    default:
      lead.nextActionAt = null;
      return saveSlot(slot);
  }
}

// A text reminder waits while the patient is answering questions by text
// (at most HOLD_MAX after it was due), so a "1" can't land on the wrong
// question. Critical reminders never wait: they close the open questions.
async function held(ctx, channel, dueAt) {
  if (channel !== 'sms') return false;
  const { patient, now, urgency } = ctx;
  const limit = new Date(dueAt.getTime() + HOLD_MAX);
  if (now >= limit) return false;
  const open = await Prompt.findOne(openQuestionsFilter(patient._id, now, new Date(now.getTime() - HOLD_MAX))).sort({ createdAt: 1 });
  if (!open) return false;
  if (urgency === 'critical') {
    await Prompt.updateMany(openQuestionsFilter(patient._id, now), { $set: { closedAt: now } });
    return false;
  }
  ctx.holdUntil = new Date(Math.min(open.createdAt.getTime() + HOLD_MAX, limit.getTime()));
  return true;
}

// Queues one reminder per deliverable phone, logged on the slot's earliest
// dose, and records each text as the question a reply will answer.
// Returns the number queued.
async function sendPatientReminder(ctx, tier, channelPref, followUp) {
  const { slot, patient, meds, groupTime, now } = ctx;
  const phones = deliverableChannels(patient, 'reminder');
  if (!phones.length) return 0;
  const channel = channelPref === 'voice' ? 'voice' : 'sms';
  const medById = new Map(meds.map((m) => [String(m._id), m]));
  const doses = slot.filter((d) => medById.has(String(d.medication))).sort(byTime);
  const items = doses.map((d) => ({ med: medById.get(String(d.medication)), scheduledTime: d.scheduledTime }));
  const ids = doses.map((d) => d._id);
  const expiresAt = new Date(Math.max(...doses.map((d) => lateUntilOf(d).getTime())));
  let queued = 0;
  for (const phone of phones) {
    const body =
      channel === 'voice'
        ? reminderCallMenu({ patient, items, groupTime })
        : patientReminderSms({ patient, items, groupTime, followUp });
    const { log, duplicate } = await queueMessage({
      kind: 'reminder',
      patient: patient._id,
      occurrence: doses[0]._id,
      doses: ids,
      tier,
      channel,
      recipient: patient._id,
      to: phone.value,
      body,
      gather: channel === 'voice' ? 'dose_confirm' : 'none',
    });
    if (log && channel === 'sms') {
      const prompt = await createPrompt({
        user: patient._id,
        to: phone.value,
        vocabulary: 'dose',
        kind: 'group',
        patient: patient._id,
        doses: ids,
        groupKey: slot[0].groupKey,
        message: log._id,
        text: body,
        expiresAt,
      });
      await closeOlderGroupPrompts(prompt, now);
    }
    // A duplicate means an earlier run already queued it, which still counts.
    if (duplicate) logger.debug('Reminder already queued', { tier, occurrence: doses[0].occurrenceId });
    queued += 1;
  }
  return queued;
}

const FAILURE_WORDS = {
  no_channel: 'there is no verified phone set to receive reminders',
  send_failed: 'the text and call could not be delivered',
  not_sent: 'a system delay stopped it from being sent',
};

async function slotLabels(doses) {
  return (await Promise.all(doses.map((o) => doseLabel(o)))).join(', ');
}

async function failDelivery(ctx, reason) {
  const [lead] = ctx.slot;
  lead.state = 'delivery_failed';
  lead.deliveryFailureReason = reason;
  lead.nextActionAt = null;
  const written = await saveSlot(ctx.slot);
  if (!written.length) return written;
  const { patient } = ctx;
  await audit(patient._id, 'system', 'doses', 'dose.delivery_failed',
    `Reminder not delivered for ${await slotLabels(written)}: ${FAILURE_WORDS[reason]}. Not counted against adherence.`, { reason });
  await notify(patient._id, {
    kind: 'delivery_failed',
    title: reason === 'no_channel' ? "We couldn't send your reminder" : "We couldn't reach you with a reminder",
    body: `${FAILURE_WORDS[reason].charAt(0).toUpperCase()}${FAILURE_WORDS[reason].slice(1)}. You can still mark the dose taken.`,
    link: reason === 'no_channel' ? '/me/settings' : '/me/dashboard',
    patient: patient._id,
    data: { at: ctx.groupTime },
    dedupKey: `failed:${lead.groupKey || lead._id}`,
  });
  // no_channel is the patient's configuration (shown on their dashboard);
  // the others are pipeline faults the team must look at.
  if (reason !== 'no_channel') {
    await raiseOpsAlert(
      'delivery_failed',
      `Reminders for ${written.length} dose(s) never reached the patient (${reason})`,
      { patient: patient.id, groupKey: lead.groupKey, reason },
      `delivery_failed:${reason}`,
    );
  }
  return written;
}

// At the deadline: if anything reached the patient (a reminder that wasn't
// reported failed, a keypress, or any reply from them since), it's a
// genuine miss and goes to the caretaker alert; if nothing did, it's
// delivery_failed (never counted against adherence, never escalated).
async function resolveDeadline(ctx) {
  const { slot, patient, now, groupTime } = ctx;
  const [lead] = slot;
  const groupIds = lead.groupKey
    ? (await DoseOccurrence.find({ groupKey: lead.groupKey }).select('_id')).map((d) => d._id)
    : slot.map((o) => o._id);
  const reached =
    (await MessageLog.exists({
      kind: 'reminder',
      $and: [
        { $or: [{ doses: { $in: groupIds } }, { occurrence: { $in: groupIds } }] },
        { $or: [{ status: { $in: REACHED_STATUSES } }, { keypressAt: { $ne: null } }] },
      ],
    })) || (await InboundMessage.exists({ user: patient._id, receivedAt: { $gte: groupTime } }));
  if (!reached) return failDelivery(ctx, 'send_failed');

  lead.state = 'missed';
  lead.missedAt = now;
  lead.nextActionAt = null;
  const written = await saveSlot(slot);
  if (!written.length) return written;
  await announceMissed(ctx, written);
  await addMissedDoses(patient, written, now);
  return written;
}

// In-app notice to the patient and every approved caretaker (whether or
// not they're reached by SMS/voice in the escalation ladder).
async function announceMissed({ patient, meds, groupTime }, doses) {
  const [lead] = doses;
  const ids = new Set(doses.map((d) => String(d.medication)));
  const names = meds.filter((m) => ids.has(String(m._id))).map((m) => m.name).join(', ');
  const first = patient.name.split(' ')[0];
  const key = `missed:${lead.groupKey || lead._id}`;
  await audit(patient._id, 'system', 'doses', 'dose.missed', `Marked missed (no confirmation by the deadline): ${await slotLabels(doses)}`);
  await notify(patient._id, {
    kind: 'dose_missed',
    title: `Missed: ${names}`,
    body: "Not confirmed in time. If you've taken it, you can still mark it taken.",
    link: '/me/dashboard',
    patient: patient._id,
    data: { at: groupTime },
    dedupKey: key,
  });
  await notify(await caretakersOf(patient._id), {
    kind: 'dose_missed',
    title: `${first} missed a dose: ${names}`,
    link: (u) => patientPath(u, patient._id),
    patient: patient._id,
    data: { at: groupTime },
    dedupKey: key,
  });
}
