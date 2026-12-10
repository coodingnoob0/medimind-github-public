import { CaretakerAlert, DoseOccurrence, User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';
import { caretakerTiers } from './caretakerAlerts.js';
import { processDueOccurrences } from './scheduler/engine.js';
import { processOutbox } from './scheduler/sender.js';
import { planGroups } from './scheduler/grouping.js';
import { TIMING, GROUP_WINDOW } from './scheduler/timing.js';

// Demo controls (env.demoControls): show what each waiting dose group and
// caretaker alert does next, and skip ahead to it. Skipping only moves that
// one timeline so its next step is due now, then runs the normal jobs: the
// reminder engine decides what happens, exactly as it would in real time.
// Admins never see medications, so doses are described by count and time.

const OPEN = ['scheduled', 'reminded', 'snoozed'];
const LOOK_AHEAD = 6 * 3600 * 1000;
const firstName = (name) => String(name || '').split(' ')[0];
const channelWord = (c) => (c === 'voice' ? 'call' : 'text');

function nextStep(lead, patient) {
  const urgency = lead.urgency === 'critical' ? 'critical' : 'standard';
  const t = TIMING[urgency];
  const prefs = patient?.reminderPreferences || {};
  const groupTime = lead.groupTime || lead.scheduledTime;
  if (lead.state === 'scheduled') return { step: `First reminder (${channelWord(prefs.first || 'sms')})`, at: lead.nextActionAt || lead.scheduledTime };
  if (lead.state === 'snoozed') return { step: 'Reminder after snooze', at: lead.snoozedUntil };
  if (!lead.followUpSent) return { step: `Follow-up ${channelWord(prefs.followUp || 'voice')}`, at: new Date(groupTime.getTime() + t.followUpAfter) };
  return { step: 'Deadline: missed (caretakers alerted), or "couldn\'t reach" if nothing got through', at: lead.deadlineAt };
}

// Open doses in the next few hours, as the reminder groups they're (or will
// be) sent in.
async function doseGroups(now) {
  const docs = await DoseOccurrence.find({
    state: { $in: OPEN },
    nextActionAt: { $ne: null },
    scheduledTime: { $lte: new Date(now.getTime() + LOOK_AHEAD) },
  }).sort({ scheduledTime: 1 });
  const groups = [];
  const grouped = new Map();
  const planned = new Map();
  for (const d of docs) {
    if (d.groupKey) {
      const key = `${d.groupKey}:${d.state}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(d);
    } else {
      const key = String(d.patient);
      if (!planned.has(key)) planned.set(key, []);
      planned.get(key).push(d);
    }
  }
  groups.push(...grouped.values());
  for (const doses of planned.values()) groups.push(...planGroups(doses));
  return groups;
}

export async function waitingSteps(now = new Date()) {
  const groups = await doseGroups(now);
  const alerts = await CaretakerAlert.find({ status: 'open' }).sort({ nextActionAt: 1 });
  const people = new Map(
    (await User.find({ _id: { $in: [...groups.map((g) => g[0].patient), ...alerts.map((a) => a.patient)] } }).select('name reminderPreferences'))
      .map((u) => [String(u._id), u]),
  );

  const doses = groups
    .map((g) => {
      const lead = g[0];
      const patient = people.get(String(lead.patient));
      return {
        id: lead._id,
        patient: patient?.name || 'Unknown',
        doses: g.length,
        scheduledTime: lead.scheduledTime,
        state: lead.state,
        critical: g.some((d) => d.urgency === 'critical'),
        ...nextStep(lead, patient),
      };
    })
    .sort((a, b) => a.at - b.at);

  const alertRows = [];
  for (const a of alerts) {
    const tiers = await caretakerTiers(a.patient);
    const tier = tiers[Math.floor(a.step / 2)];
    const step = tier
      ? `${a.step % 2 === 0 ? 'Text' : 'Call'} ${tier.map((c) => firstName(c.name)).join(' and ')}`
      : 'Ladder ends: nobody left to contact';
    alertRows.push({ id: a._id, patient: people.get(String(a.patient))?.name || 'Unknown', doses: a.doses.length, step, at: a.nextActionAt });
  }
  return { doses, alerts: alertRows };
}

// Moves one dose group's timeline so its next step is due now.
async function skipDoseGroup(id, now) {
  const dose = await DoseOccurrence.findById(id);
  if (!dose || !OPEN.includes(dose.state)) throw new HttpError(409, 'That dose is no longer waiting');
  let group;
  if (dose.groupKey) {
    group = await DoseOccurrence.find({ groupKey: dose.groupKey, state: dose.state });
  } else {
    // Not reminded yet: start the group it's planned into, from its first dose.
    const nearby = await DoseOccurrence.find({
      patient: dose.patient,
      state: 'scheduled',
      groupKey: null,
      scheduledTime: { $gte: new Date(dose.scheduledTime.getTime() - GROUP_WINDOW), $lte: new Date(dose.scheduledTime.getTime() + GROUP_WINDOW) },
    });
    group = planGroups(nearby).find((g) => g.some((d) => d._id.equals(dose._id))) || [dose];
  }
  const [lead] = group;
  const t = TIMING[group.some((d) => d.urgency === 'critical') ? 'critical' : 'standard'];
  const groupTime = lead.groupTime || lead.scheduledTime;
  let set;
  if (lead.state === 'scheduled') {
    // The engine sends the first reminder and forms the group.
    await DoseOccurrence.updateOne({ _id: lead._id, state: 'scheduled' }, { $set: { nextActionAt: now, lockedUntil: null }, $inc: { version: 1 } });
    return { patient: lead.patient, step: 'first reminder', count: group.length };
  }
  if (lead.state === 'snoozed') {
    const ahead = Math.max(0, lead.snoozedUntil - now);
    set = { snoozedUntil: now, deadlineAt: new Date(lead.deadlineAt.getTime() - ahead) };
  } else if (!lead.followUpSent) {
    const ahead = Math.max(0, groupTime.getTime() + t.followUpAfter - now);
    set = { groupTime: new Date(groupTime.getTime() - ahead), deadlineAt: new Date(lead.deadlineAt.getTime() - ahead) };
  } else {
    const ahead = Math.max(0, lead.deadlineAt - now);
    set = { groupTime: new Date(groupTime.getTime() - ahead), deadlineAt: now };
  }
  await DoseOccurrence.updateMany(
    { _id: { $in: group.map((d) => d._id) }, state: lead.state },
    { $set: { ...set, nextActionAt: now, lockedUntil: null }, $inc: { version: 1 } },
  );
  const step = lead.state === 'snoozed' ? 'reminder after snooze' : lead.followUpSent ? 'deadline' : 'follow-up';
  return { patient: lead.patient, step, count: group.length };
}

async function skipAlert(id, now) {
  const alert = await CaretakerAlert.findOneAndUpdate(
    { _id: id, status: 'open' },
    { $set: { nextActionAt: now, lockedUntil: null } },
    { returnDocument: 'after' },
  );
  if (!alert) throw new HttpError(409, 'That alert is no longer waiting');
  return { patient: alert.patient, step: 'next caretaker alert step', count: alert.doses.length };
}

// Skips one timeline ahead, then runs the reminder and send jobs so the
// step happens straight away.
export async function skipAhead({ type, id }, now = new Date()) {
  const done = type === 'alert' ? await skipAlert(id, now) : await skipDoseGroup(id, now);
  await processDueOccurrences(now);
  await processOutbox(now);
  const patient = await User.findById(done.patient).select('name email profileId');
  return { ...done, patient };
}

export async function runJobsNow(now = new Date()) {
  const advanced = await processDueOccurrences(now);
  const sent = await processOutbox(now);
  return { advanced, sent };
}
