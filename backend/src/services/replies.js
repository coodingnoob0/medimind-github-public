import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { CaretakerAlert, DoseChange, DoseOccurrence, InboundMessage, MessageLog, Prompt, ProviderAlert, User } from '../models/index.js';
import { raiseOpsAlert } from './ops.js';
import { confirmDose, snoozeDose, reportNotTaken, restoreDose, lateUntilOf, confirmBlocker } from './doses.js';
import { snapshot } from './doseWrites.js';
import { acknowledgeAlert } from './caretakerAlerts.js';
import { currentPrompt, closeOlderGroupPrompts } from './prompts.js';
import {
  medText,
  spoken,
  reminderOptions,
  reminderCallMenu,
  itemCallQuestion,
  alertCallIntro,
  REMINDER_CALL_INTRO,
} from './scheduler/messages.js';
import {
  QUESTION_TTL,
  UNDO_WINDOW,
  LATE_CHECK_GROUPS,
  LIST_THRESHOLD,
  INBOUND_PER_HOUR,
  UNKNOWN_REPLY_EVERY,
  MAX_SNOOZES,
  SNOOZE_MINUTES,
} from './scheduler/timing.js';

// Replies by text and keypresses on calls. The rules are in
// docs/reminder-workflow-spec.md ("Text replies", "Phone calls"); in short:
//   - a text answers the most recent open question MediMind sent that
//     phone (prompts.js); never guess, ask again;
//   - every answer says what it recorded and can be undone for 10 minutes;
//   - caretaker alerts are acknowledged with OK, never with a digit by text.

const YES = new Set(['1', 'YES', 'Y', 'YEP', 'YEAH', 'TAKEN', 'TOOK', 'DONE']);
const NO = new Set(['2', 'NO', 'N', 'NOPE', 'NOT']);
const SNOOZE = new Set(['2', 'SNOOZE', 'LATER']);
const SOME = new Set(['3', 'SOME', 'SKIP', 'SKIPPED', 'PARTIAL']);
const NONE = new Set(['NO', 'N', 'NONE', 'NOPE']);
const ACK = new Set(['OK', 'OKAY', 'ACK', 'K', 'SEEN']);
// Handled by Twilio's opt-out handling; we only record them.
const TWILIO_KEYWORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'START', 'UNSTOP', 'HELP', 'INFO']);

const minutes = (ms) => Math.round(ms / 60000);
const UNDO_HINT = `Reply UNDO within ${minutes(UNDO_WINDOW)} min to change this.`;
const PHARMACIST = 'Not sure what to do about a missed dose? Ask your pharmacist.';
const ALREADY = 'Those doses were already recorded. You can see them in the MediMind app.';
const HELP_TEXT =
  `Reply 1 when you've taken your medications, 2 to be reminded in ${Math.round(SNOOZE_MINUTES)} min, ` +
  '3 if you skipped or took only some. Caretakers: reply OK to an alert. Reply UNDO to change your last answer.';
const firstName = (name) => String(name || '').split(' ')[0];
const word = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const plural = (n, one, many) => (n === 1 ? one : many);

const clock = (date, zone) => DateTime.fromJSDate(date).setZone(zone).toFormat('h:mm a');
const named = (d, zone) => `${medText(d.medication)} (${clock(d.scheduledTime, zone)}${d.late ? ', late' : ''})`;

async function loadDoses(ids) {
  const docs = await DoseOccurrence.find({ _id: { $in: ids } }).populate('medication', 'name strength textLabel');
  return docs.sort((a, b) => a.scheduledTime - b.scheduledTime || String(a._id).localeCompare(String(b._id)));
}

// ---------- change records (UNDO) ----------

async function record(ctx, action, r) {
  if (!r.changed) return;
  const entry = {
    dose: r.after._id,
    action,
    before: { ...snapshot(r.before), escalationStatus: r.before.escalation?.status ?? null },
    after: { state: r.after.state, version: r.after.version },
  };
  if (ctx.change) {
    await DoseChange.updateOne({ _id: ctx.change._id }, { $push: { entries: entry } });
    ctx.change.entries.push(entry);
  } else {
    ctx.change = await DoseChange.create({ patient: r.after.patient, actor: ctx.user._id, channel: ctx.channel, from: ctx.from, entries: [entry] });
  }
}

async function finishChange(ctx) {
  if (!ctx.change) return;
  await DoseChange.updateOne(
    { _id: ctx.change._id },
    { $addToSet: { answeredPrompts: { $each: ctx.answeredPrompts }, createdPrompts: { $each: ctx.createdPrompts } } },
  );
}

const ACTIONS = { confirm: confirmDose, snooze: snoozeDose, not_taken: reportNotTaken };

// One action on one dose. A refusal (already confirmed, too late, snooze
// limit) is returned, not thrown, so the rest of an answer still applies.
async function act(ctx, action, dose) {
  try {
    const r = await ACTIONS[action](dose._id, { actorId: ctx.user._id, channel: ctx.channel, now: ctx.now });
    await record(ctx, action, r);
    return { ok: true, changed: r.changed, dose: r.after };
  } catch (err) {
    if (err.status === 409 || err.status === 404) return { ok: false, dose, reason: err.message };
    throw err;
  }
}

// What this conversation recorded: [{ name, taken, late }], snoozes left out.
async function recorded(ctx, { speak = false } = {}) {
  if (!ctx.change?.entries.length) return [];
  const doses = new Map((await loadDoses(ctx.change.entries.map((e) => e.dose))).map((d) => [String(d._id), d]));
  return ctx.change.entries
    .filter((e) => e.action !== 'snooze')
    .map((e) => {
      const d = doses.get(String(e.dose));
      const name = medText(d.medication);
      return { name: speak ? spoken(name) : name, taken: e.action === 'confirm', late: d.late };
    });
}
const inWords = (parts) => parts.map((p) => `${p.name} ${p.taken ? `taken${p.late ? ' (late)' : ''}` : 'not taken'}`).join(', ');

// ---------- prompts ----------

async function claim(ctx, prompt) {
  const claimed = await Prompt.findOneAndUpdate(
    { _id: prompt._id, answeredAt: null, closedAt: null },
    { $set: { answeredAt: ctx.now } },
    { returnDocument: 'after' },
  );
  if (!claimed) return false;
  ctx.answeredPrompts.push(prompt._id);
  await closeOlderGroupPrompts(prompt, ctx.now);
  return true;
}

async function ask(ctx, fields) {
  const prompt = await Prompt.create({
    user: ctx.user._id,
    to: ctx.from,
    vocabulary: 'dose',
    patient: ctx.user._id,
    expiresAt: new Date(ctx.now.getTime() + QUESTION_TTL),
    ...fields,
  });
  ctx.createdPrompts.push(prompt._id);
  return prompt;
}

const itemText = (d, zone) => `Did you take ${medText(d.medication)} (${clock(d.scheduledTime, zone)})? Reply 1 = yes, 2 = no.`;
const listText = (doses, zone) =>
  `Which did you take? Reply with the numbers, e.g. 1 3, or NO if none.\n${doses.map((d, i) => `${i + 1} ${medText(d.medication)} (${clock(d.scheduledTime, zone)})`).join('\n')}`;

function lateCheckText(doses, zone, now) {
  const day = DateTime.fromJSDate(doses[0].scheduledTime).setZone(zone).hasSame(DateTime.fromJSDate(now).setZone(zone), 'day') ? 'earlier today' : 'yesterday';
  if (doses.length === 1) {
    return `Your ${clock(doses[0].scheduledTime, zone)} ${medText(doses[0].medication)} is still not confirmed. Did you take it ${day}? Reply 1 = yes, 2 = no.\n${PHARMACIST}`;
  }
  return (
    `Your ${clock(doses[0].scheduledTime, zone)} medications are still not confirmed: ${doses.map((d) => medText(d.medication)).join(', ')}. ` +
    `Did you take them ${day}? Reply 1 = all, 2 = none, 3 = some.\n${PHARMACIST}`
  );
}

// Earlier doses still waiting (missed or never reached, inside their late
// window, not asked about yet), grouped as they were reminded, newest first.
async function earlierGroups(patientId, excludeIds, now) {
  const docs = await DoseOccurrence.find({
    patient: patientId,
    state: { $in: ['missed', 'delivery_failed'] },
    patientReport: null,
    lateCheckAskedAt: null,
    _id: { $nin: excludeIds },
    scheduledTime: { $gt: new Date(now.getTime() - 24 * 3600 * 1000) },
  }).sort({ scheduledTime: -1 });
  const groups = new Map();
  for (const d of docs.filter((x) => lateUntilOf(x) > now)) {
    const key = d.groupKey || String(d._id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d._id);
  }
  return [...groups.values()];
}

// After an answer: ask about the newest earlier group still waiting, at
// most LATE_CHECK_GROUPS groups per reply chain.
async function askEarlier(ctx, prompt, answeredIds) {
  let groups;
  let more = false;
  if (prompt.lateChain) {
    groups = (prompt.laterGroups || []).filter((g) => g.length);
  } else {
    const found = await earlierGroups(ctx.user._id, answeredIds, ctx.now);
    groups = found.slice(0, LATE_CHECK_GROUPS);
    more = found.length > LATE_CHECK_GROUPS;
  }
  for (const [i, ids] of groups.entries()) {
    const doses = (await loadDoses(ids)).filter((d) => !confirmBlocker(d, ctx.now) && !d.patientReport);
    if (!doses.length) continue;
    await DoseOccurrence.updateMany({ _id: { $in: doses.map((d) => d._id) } }, { $set: { lateCheckAskedAt: ctx.now } });
    const text = lateCheckText(doses, ctx.user.timezone, ctx.now) + (more ? '\nYou can update any older doses in the MediMind app.' : '');
    await ask(ctx, {
      kind: 'late_check',
      doses: doses.map((d) => d._id),
      groupKey: doses[0].groupKey,
      laterGroups: groups.slice(i + 1),
      lateChain: true,
      text,
    });
    return [text];
  }
  return [];
}

// ---------- answering dose questions ----------

async function recordTaken(ctx, prompt, doses) {
  const open = doses.filter((d) => !confirmBlocker(d, ctx.now));
  const done = [];
  for (const d of open) {
    const r = await act(ctx, 'confirm', d);
    if (r.ok && r.changed) done.push(r.dose);
  }
  if (!done.length) return [ALREADY];
  const withMeds = await loadDoses(done.map((d) => d._id));
  return [
    `Recorded as taken: ${withMeds.map((d) => named(d, ctx.user.timezone)).join(', ')}.`,
    UNDO_HINT,
    ...(await askEarlier(ctx, prompt, prompt.doses)),
  ];
}

async function recordNotTaken(ctx, prompt, doses) {
  for (const d of doses.filter((x) => !confirmBlocker(x, ctx.now))) await act(ctx, 'not_taken', d);
  const parts = await recorded(ctx);
  if (!parts.length) return [ALREADY];
  return [`Recorded: ${inWords(parts)}.`, UNDO_HINT, ...(await askEarlier(ctx, prompt, prompt.doses))];
}

async function snoozeGroup(ctx, doses) {
  const reminded = doses.filter((d) => d.state === 'reminded');
  if (!reminded.length) {
    if (doses.some((d) => ['missed', 'delivery_failed'].includes(d.state))) {
      return [`That dose is past its time. Reply 1 if you took ${plural(doses.length, 'it', 'them')}, or 3 if you skipped or took only some.`];
    }
    if (doses.some((d) => d.state === 'snoozed')) return ["It's already snoozed. We'll remind you again soon."];
    return [ALREADY];
  }
  if (reminded.some((d) => d.snoozeCount >= MAX_SNOOZES)) {
    return [`It can't be snoozed again. Reply 1 if you took ${plural(doses.length, 'it', 'them')}, or 3 if you skipped or took only some.`];
  }
  for (const d of reminded) await act(ctx, 'snooze', d);
  return [`OK, we'll remind you again in ${Math.round(SNOOZE_MINUTES)} minutes.`];
}

// "3": one question per medication, or a numbered list for long groups.
async function startQuestions(ctx, prompt, doses) {
  const open = doses.filter((d) => !confirmBlocker(d, ctx.now));
  if (!open.length) return [ALREADY];
  if (open.length === 1) return recordNotTaken(ctx, prompt, open);
  const carry = { groupKey: prompt.groupKey, lateChain: prompt.lateChain, laterGroups: prompt.laterGroups };
  if (open.length > LIST_THRESHOLD) {
    const text = listText(open, ctx.user.timezone);
    await ask(ctx, { ...carry, kind: 'list', doses: open.map((d) => d._id), text });
    return [text];
  }
  const text = itemText(open[0], ctx.user.timezone);
  await ask(ctx, { ...carry, kind: 'item', doses: [open[0]._id], queue: open.slice(1).map((d) => d._id), text });
  return [text];
}

async function answerGroup(ctx, prompt, first) {
  const doses = await loadDoses(prompt.doses);
  const late = prompt.kind === 'late_check';
  const single = late && doses.length === 1;
  let action = null;
  if (YES.has(first)) action = 'taken';
  else if (!late && SNOOZE.has(first)) action = 'snooze';
  else if (late && (NO.has(first) || NONE.has(first))) action = 'none';
  else if (!single && SOME.has(first)) action = 'some';

  if (!action) {
    const again = late ? prompt.text : reminderOptions(doses.length);
    return { outcome: 'not_understood', lines: [`Sorry, I didn't understand. ${again}`] };
  }
  if (action === 'snooze') return { intent: 'snooze', outcome: 'snoozed', lines: await snoozeGroup(ctx, doses) };
  if (!(await claim(ctx, prompt))) return { outcome: 'already_answered', lines: [ALREADY] };
  if (action === 'taken') return { intent: 'taken', outcome: 'recorded', lines: await recordTaken(ctx, prompt, doses) };
  if (action === 'none') return { intent: 'not_taken', outcome: 'recorded', lines: await recordNotTaken(ctx, prompt, doses) };
  return { intent: 'some', outcome: 'asked', lines: await startQuestions(ctx, prompt, doses) };
}

async function finishQuestions(ctx, prompt) {
  const parts = await recorded(ctx);
  if (!parts.length) return [ALREADY];
  const answered = ctx.change.entries.map((e) => e.dose);
  return [`Recorded: ${inWords(parts)}.`, UNDO_HINT, ...(await askEarlier(ctx, prompt, answered))];
}

async function answerItem(ctx, prompt, first) {
  const [dose] = await loadDoses([prompt.doses[0]]);
  const action = YES.has(first) ? 'confirm' : NO.has(first) ? 'not_taken' : null;
  if (!action) return { outcome: 'not_understood', lines: [`Sorry, I didn't understand. ${itemText(dose, ctx.user.timezone)}`] };
  if (!(await claim(ctx, prompt))) return { outcome: 'already_answered', lines: [ALREADY] };
  await act(ctx, action, dose);
  const next = (await loadDoses(prompt.queue)).filter((d) => !confirmBlocker(d, ctx.now));
  if (next.length) {
    const text = itemText(next[0], ctx.user.timezone);
    await ask(ctx, {
      kind: 'item',
      doses: [next[0]._id],
      queue: next.slice(1).map((d) => d._id),
      groupKey: prompt.groupKey,
      lateChain: prompt.lateChain,
      laterGroups: prompt.laterGroups,
      change: ctx.change?._id,
      text,
    });
    return { intent: action, outcome: 'asked', lines: [text] };
  }
  return { intent: action, outcome: 'recorded', lines: await finishQuestions(ctx, prompt) };
}

async function answerList(ctx, prompt, text, first) {
  const doses = await loadDoses(prompt.doses);
  const none = NONE.has(first);
  const numbers = none ? [] : (text.match(/\d+/g) || []).map(Number);
  if (!none && (!numbers.length || numbers.some((n) => n < 1 || n > doses.length))) {
    return { outcome: 'not_understood', lines: [`Sorry, I didn't understand. ${prompt.text}`] };
  }
  if (!(await claim(ctx, prompt))) return { outcome: 'already_answered', lines: [ALREADY] };
  for (const [i, d] of doses.entries()) {
    if (confirmBlocker(d, ctx.now)) continue;
    await act(ctx, numbers.includes(i + 1) ? 'confirm' : 'not_taken', d);
  }
  return { intent: 'numbers', outcome: 'recorded', lines: await finishQuestions(ctx, prompt) };
}

async function answerDose(ctx, text, first) {
  const prompt = await currentPrompt(ctx.from, 'dose', ctx.now);
  if (!prompt) {
    const known = [YES, NO, SNOOZE, SOME].some((s) => s.has(first));
    return {
      intent: known ? 'dose' : 'unknown',
      outcome: 'nothing_waiting',
      lines: [known ? "There's nothing waiting for a reply right now. You can update older doses in the MediMind app." : HELP_TEXT],
    };
  }
  ctx.prompt = prompt;
  if (prompt.change) ctx.change = await DoseChange.findById(prompt.change);
  if (prompt.kind === 'item') return answerItem(ctx, prompt, first);
  if (prompt.kind === 'list') return answerList(ctx, prompt, text, first);
  return answerGroup(ctx, prompt, first);
}

// ---------- UNDO ----------

async function undoLast(ctx) {
  const change = await DoseChange.findOneAndUpdate(
    { from: ctx.from, undoneAt: null, createdAt: { $gte: new Date(ctx.now.getTime() - UNDO_WINDOW) }, 'entries.0': { $exists: true } },
    { $set: { undoneAt: ctx.now } },
    { sort: { createdAt: -1, _id: -1 }, returnDocument: 'after' },
  );
  if (!change) {
    return { intent: 'undo', outcome: 'nothing_to_undo', lines: [`There's nothing to undo. Changes older than ${minutes(UNDO_WINDOW)} minutes can be made in the MediMind app.`] };
  }
  const restored = [];
  const kept = [];
  for (const entry of [...change.entries].reverse()) {
    ((await restoreDose(entry, { actorId: ctx.user._id, now: ctx.now })) ? restored : kept).push(entry);
  }
  const created = await Prompt.find({ _id: { $in: change.createdPrompts } });
  await Prompt.updateMany({ _id: { $in: created.map((p) => p._id) }, closedAt: null }, { $set: { closedAt: ctx.now } });
  const askedLater = created.filter((p) => p.kind === 'late_check').flatMap((p) => p.doses);
  if (askedLater.length) await DoseOccurrence.updateMany({ _id: { $in: askedLater } }, { $set: { lateCheckAskedAt: null } });
  await Prompt.updateMany({ _id: { $in: change.answeredPrompts }, expiresAt: { $gt: ctx.now } }, { $set: { answeredAt: null, closedAt: null } });

  const zone = ctx.user.timezone;
  const doses = new Map((await loadDoses(change.entries.map((e) => e.dose))).map((d) => [String(d._id), d]));
  const names = (entries) => entries.map((e) => named(doses.get(String(e.dose)), zone)).join(', ');
  const lines = [];
  const back = restored.filter((e) => e.action !== 'snooze');
  const snoozes = restored.filter((e) => e.action === 'snooze');
  if (back.length) lines.push(`Undone: ${names(back)} ${plural(back.length, 'is', 'are')} back to not confirmed.`);
  if (snoozes.length) lines.push(`Undone: the snooze for ${names(snoozes)}.`);
  if (kept.length) lines.push(`${names(kept)} changed since, so ${plural(kept.length, 'it was', 'they were')} left as ${plural(kept.length, 'it is', 'they are')}.`);
  return { intent: 'undo', outcome: restored.length ? 'undone' : 'undo_nothing_left', lines };
}

// ---------- caretaker alerts (OK) ----------

async function answerAlert(ctx) {
  const prompt = await currentPrompt(ctx.from, 'alert', ctx.now);
  let alertId = prompt?.caretakerAlert;
  if (!alertId) {
    // No open question (e.g. someone else already acknowledged and the
    // alert's questions were closed): use their latest alert from the last
    // day, so they're told it's handled rather than "nothing waiting".
    const latest = await CaretakerAlert.findOne({
      notified: ctx.user._id,
      updatedAt: { $gt: new Date(ctx.now.getTime() - 24 * 3600 * 1000) },
    }).sort({ createdAt: -1 });
    alertId = latest?._id;
  }
  if (!alertId) return { intent: 'ack', outcome: 'nothing_waiting', lines: ["There's nothing waiting for acknowledgement."] };
  try {
    const { patient, othersTold } = await acknowledgeAlert(alertId, ctx.user, 'sms', ctx.now);
    if (prompt) await Prompt.updateOne({ _id: prompt._id }, { $set: { answeredAt: ctx.now } });
    return {
      intent: 'ack',
      outcome: 'acknowledged',
      patient: patient._id,
      lines: [`Thanks. You've acknowledged ${firstName(patient.name)}'s missed dose.${othersTold ? " Others have been told you're handling it." : ''}`],
    };
  } catch (err) {
    if (err.status !== 409) throw err;
    const alert = await CaretakerAlert.findById(alertId).populate('patient', 'name').populate('acknowledgedBy', 'name');
    const by = alert.acknowledgedBy ? ` by ${firstName(alert.acknowledgedBy.name)}` : '';
    return { intent: 'ack', outcome: 'already_handled', patient: alert.patient?._id, lines: [`${firstName(alert.patient?.name)}'s alert was already handled${by}.`] };
  }
}

// ---------- incoming text ----------

// Returns the reply to send (TwiML <Message>), or null for no reply.
export async function handleInboundSms({ from, body, now = new Date() }) {
  const text = String(body || '').trim();
  const first = word(text.split(/\s+/)[0]);
  const save = async (fields) => {
    await InboundMessage.create({ from, body: text, receivedAt: now, ...fields });
    return fields.reply ?? null;
  };

  const lastHour = await InboundMessage.countDocuments({ from, receivedAt: { $gt: new Date(now.getTime() - 3600 * 1000) } });
  if (lastHour >= INBOUND_PER_HOUR) {
    if (lastHour === INBOUND_PER_HOUR) {
      await raiseOpsAlert('inbound_rate_limited', `More than ${INBOUND_PER_HOUR} texts in an hour from ${from}; ignoring the rest of this hour`, { from }, `inbound_rate:${from}`);
    }
    return save({ outcome: 'rate_limited' });
  }
  if (TWILIO_KEYWORDS.has(first)) return save({ intent: 'keyword', outcome: 'keyword' });

  const user = await User.findOne({ channels: { $elemMatch: { kind: 'phone', value: from, verificationStatus: 'verified' } } });
  if (!user) {
    const replied = await InboundMessage.exists({ from, outcome: 'unknown_number', receivedAt: { $gt: new Date(now.getTime() - UNKNOWN_REPLY_EVERY) } });
    if (replied) return save({ outcome: 'unknown_number_silent' });
    return save({ outcome: 'unknown_number', reply: "MediMind: this number isn't linked to a MediMind account." });
  }

  const ctx = { user, from, now, channel: 'sms', change: null, answeredPrompts: [], createdPrompts: [] };
  let result;
  if (first === 'UNDO') result = await undoLast(ctx);
  else if (ACK.has(first)) result = await answerAlert(ctx);
  else result = await answerDose(ctx, text, first);
  await finishChange(ctx);
  const reply = result.lines.length ? `MediMind: ${result.lines.join('\n')}` : null;
  return save({
    user: user._id,
    intent: result.intent,
    outcome: result.outcome,
    prompt: ctx.prompt?._id,
    patient: result.patient || (result.intent === 'ack' ? undefined : user._id),
    change: ctx.change?._id,
    reply,
  });
}

// ---------- calls ----------

async function loadCall(logId) {
  if (!logId || !mongoose.isValidObjectId(logId)) return null;
  return MessageLog.findById(logId);
}

// Each question on a call gets its own number, so the same key pressed at
// two different questions isn't mistaken for a redelivered webhook.
async function nextGather(log) {
  const updated = await MessageLog.findOneAndUpdate({ _id: log._id }, { $inc: { 'call.n': 1 } }, { returnDocument: 'after' });
  return updated.call?.n || 1;
}

async function introFor(log) {
  if (log.gather === 'dose_confirm') return REMINDER_CALL_INTRO;
  if (log.gather === 'escalation_ack') return alertCallIntro(await User.findById(log.patient).select('name'));
  return 'Hello, this is MediMind with an alert about one of your patients. Press 1 to hear it.';
}

async function callDoses(log) {
  const doses = await loadDoses(log.doses?.length ? log.doses : [log.occurrence]);
  return doses.filter((d) => !confirmBlocker(d, new Date()));
}

async function doseMenu(log) {
  const open = await callDoses(log);
  if (!open.length) return null;
  const patient = await User.findById(log.recipient);
  return reminderCallMenu({ patient, items: open.map((d) => ({ med: d.medication, scheduledTime: d.scheduledTime })), groupTime: open[0].groupTime || open[0].scheduledTime });
}

const CALL_DONE = 'These doses have already been recorded. Thank you. Goodbye.';

async function setCall(log, fields) {
  const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`call.${k}`, v]));
  await MessageLog.updateOne({ _id: log._id }, { $set: set });
}

// The call was answered. Returns { say, gather, n }.
export async function callAnswered(logId) {
  const log = await loadCall(logId);
  if (!log) return { say: 'Sorry, this call could not be completed. Goodbye.', gather: false };
  if (log.gather === 'none') return { say: `${log.body} Please check MediMind or reply to our text message.`, gather: false };
  await setCall(log, { step: 'intro' });
  return { say: await introFor(log), gather: true, n: await nextGather(log) };
}

async function callSummary(ctx) {
  const parts = await recorded(ctx, { speak: true });
  if (!parts.length) return CALL_DONE;
  const said = parts.map((p) => `${p.name} recorded as ${p.taken ? `taken${p.late ? ', late' : ''}` : 'not taken'}`).join('. ');
  return `Thank you. ${said}. To change this, reply UNDO to our text within ${minutes(UNDO_WINDOW)} minutes, or use the app. Goodbye.`;
}

async function doseCall(log, step, digit, now) {
  const ctx = {
    user: await User.findById(log.recipient),
    from: log.to,
    now,
    channel: 'voice',
    change: log.call?.change ? await DoseChange.findById(log.call.change) : null,
    answeredPrompts: [],
    createdPrompts: [],
  };
  const finish = async (say) => {
    await setCall(log, { step: 'done', change: ctx.change?._id });
    return { say, gather: false };
  };
  const again = async (say) => {
    await setCall(log, { change: ctx.change?._id });
    return { say, gather: true, n: await nextGather(log) };
  };

  if (step === 'menu') {
    const open = await callDoses(log);
    const menu = await doseMenu(log);
    if (!menu) return finish(CALL_DONE);
    if (digit === '9') return again(menu);
    if (digit === '1') {
      for (const d of open) await act(ctx, 'confirm', d);
      return finish(await callSummary(ctx));
    }
    if (digit === '2') {
      const reminded = open.filter((d) => d.state === 'reminded');
      if (!reminded.length || reminded.some((d) => d.snoozeCount >= MAX_SNOOZES)) return again(`Sorry, this can't be snoozed now. ${menu}`);
      for (const d of reminded) await act(ctx, 'snooze', d);
      return finish(`OK. We will remind you again in ${Math.round(SNOOZE_MINUTES)} minutes. Goodbye.`);
    }
    if (digit === '3') {
      if (open.length === 1) {
        await act(ctx, 'not_taken', open[0]);
        return finish(await callSummary(ctx));
      }
      await setCall(log, { step: 'item', queue: open.map((d) => d._id) });
      return again(itemCallQuestion(open[0].medication));
    }
    return again(`Sorry, that was not an option. ${menu}`);
  }

  // step === 'item'
  const queue = log.call?.queue || [];
  const [current] = await loadDoses(queue.slice(0, 1));
  if (!current) return finish(await callSummary(ctx));
  const action = digit === '1' ? 'confirm' : digit === '2' ? 'not_taken' : null;
  if (!action) return again(`Sorry, that was not an option. ${itemCallQuestion(current.medication)}`);
  if (!confirmBlocker(current, now)) await act(ctx, action, current);
  const rest = queue.slice(1);
  await setCall(log, { queue: rest, change: ctx.change?._id });
  const [next] = await loadDoses(rest.slice(0, 1));
  if (next) return again(itemCallQuestion(next.medication));
  return finish(await callSummary(ctx));
}

// A key pressed on a call. Returns { say, gather, n }.
export async function handleGather({ logId, digits, now = new Date() }) {
  const log = await loadCall(logId);
  if (!log) return { say: 'Sorry, something went wrong. Goodbye.', gather: false };
  const digit = String(digits || '').trim().slice(0, 1);
  if (!log.keypressAt) await MessageLog.updateOne({ _id: log._id, keypressAt: null }, { $set: { keypressAt: now } });
  const step = log.call?.step || 'intro';
  if (step === 'done') return { say: 'Thank you. Goodbye.', gather: false };

  if (step === 'intro') {
    if (digit !== '1') return { say: await introFor(log), gather: true, n: await nextGather(log) };
    await setCall(log, { step: 'menu' });
    if (log.gather === 'dose_confirm') {
      const menu = await doseMenu(log);
      if (!menu) {
        await setCall(log, { step: 'done' });
        return { say: CALL_DONE, gather: false };
      }
      return { say: menu, gather: true, n: await nextGather(log) };
    }
    return { say: log.body, gather: true, n: await nextGather(log) };
  }

  if (log.gather === 'dose_confirm') return doseCall(log, step, digit, now);

  if (digit !== '1') return { say: log.body, gather: true, n: await nextGather(log) };
  await setCall(log, { step: 'done' });
  if (log.gather === 'escalation_ack') {
    const user = await User.findById(log.recipient);
    try {
      await acknowledgeAlert(log.caretakerAlert, user, 'voice', now);
      return { say: 'Thank you. Others have been told you are handling it. Goodbye.', gather: false };
    } catch (err) {
      if (err.status !== 409 && err.status !== 404) throw err;
      return { say: 'This alert has already been handled. Goodbye.', gather: false };
    }
  }
  if (log.gather === 'alert_ack') {
    await ProviderAlert.updateOne({ _id: log.providerAlert, open: true }, { $set: { open: false, acknowledgedAt: now } });
    return { say: 'Thank you. The alert has been acknowledged. Goodbye.', gather: false };
  }
  return { say: 'Thank you. Goodbye.', gather: false };
}
