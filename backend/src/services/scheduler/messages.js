import { DateTime } from 'luxon';
import { formatTime } from '../../utils/time.js';
import { SNOOZE_MINUTES } from './timing.js';

// Message text. Texts and calls name each medication (or the patient's own
// text label for it), because per-medication replies need it; nothing else
// health-related goes in. Calls never say a name before a keypress, so an
// answering machine never hears one. First names only.

const firstName = (name) => String(name || '').split(' ')[0];
const snoozeMin = () => Math.round(SNOOZE_MINUTES);

// What texts and calls call a medication.
export const medText = (m) => m?.textLabel || [m?.name, m?.strength].filter(Boolean).join(' ') || 'your medication';

// For text-to-speech: units read as words.
export const spoken = (s) =>
  String(s)
    .replace(/(\d)\s*mcg\b/gi, '$1 micrograms')
    .replace(/(\d)\s*mg\b/gi, '$1 milligrams')
    .replace(/(\d)\s*ml\b/gi, '$1 millilitres')
    .replace(/(\d)\s*%/g, '$1 percent');

const speechList = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const clock = (date, zone) => DateTime.fromJSDate(date).setZone(zone).toFormat('h:mm a');

// The time a reminder is "for": the group's earliest dose. Normally the
// same as groupTime; admin demo controls move groupTime to make a step due
// now, and the text must still say the dose's real time.
const shownTime = (items, groupTime) =>
  items.length ? new Date(Math.min(...items.map((i) => i.scheduledTime.getTime()))) : groupTime;

// items: [{ med, scheduledTime }] for one reminder group, in time order.
function namesWithTimes(items, groupTime, zone) {
  return items.map((i) =>
    i.scheduledTime.getTime() === groupTime.getTime() ? medText(i.med) : `${medText(i.med)} (${clock(i.scheduledTime, zone)})`,
  );
}

export function reminderOptions(count) {
  const one = count === 1;
  return `Reply 1 if you took ${one ? 'it' : 'all'}, 2 to remind you in ${snoozeMin()} min, 3 if you ${one ? 'skipped it' : 'skipped or took only some'}.`;
}

export function patientReminderSms({ patient, items, groupTime: anchor, followUp }) {
  const groupTime = shownTime(items, anchor);
  const time = formatTime(groupTime, patient.timezone);
  const s = items.length === 1 ? '' : 's';
  const lead = followUp ? 'Reminder: your' : 'Time for your';
  return `MediMind: ${lead} ${time} medication${s}: ${namesWithTimes(items, groupTime, patient.timezone).join(', ')}. ${reminderOptions(items.length)}`;
}

// Calls. The first thing said never names a medication.
export const REMINDER_CALL_INTRO = 'Hello, this is MediMind with your medication reminder. Press 1 to hear it.';
export const NO_KEYPRESS = 'Please check your text messages or the MediMind app. Goodbye.';

export function reminderCallMenu({ patient, items, groupTime: anchor }) {
  const groupTime = shownTime(items, anchor);
  const one = items.length === 1;
  const names = speechList(items.map((i) => spoken(medText(i.med))));
  return (
    `It's time for your ${clock(groupTime, patient.timezone)} medication${one ? '' : 's'}: ${names}. ` +
    `Press 1 if you took ${one ? 'it' : 'all of them'}. Press 2 to be reminded in ${snoozeMin()} minutes. ` +
    `Press 3 if you ${one ? 'skipped it' : 'skipped or took only some'}. Press 9 to hear this again.`
  );
}

export const itemCallQuestion = (med) => `${spoken(medText(med))}. Press 1 if you took it, 2 if you did not.`;

// Caretaker alerts. Times are in the caretaker's own timezone.
// items: [{ med, scheduledTime }]
function alertDoses(items, caretaker) {
  if (items.length === 1) {
    return `the dose due at ${formatTime(items[0].scheduledTime, caretaker.timezone)} (your time): ${medText(items[0].med)}`;
  }
  return `${items.length} doses (your time): ${items.map((i) => `${formatTime(i.scheduledTime, caretaker.timezone)} ${medText(i.med)}`).join('; ')}`;
}

const ACK_HINT = "Reply OK to let others know you're handling it.";

export function escalationSms({ patient, caretaker, items, critical }) {
  const important = critical ? 'an important dose, ' : '';
  return `MediMind: ${firstName(patient.name)} hasn't confirmed ${important}${alertDoses(items, caretaker)}. ${ACK_HINT}`;
}

export const alertCallIntro = (patient) => `Hello, this is MediMind with an alert about ${firstName(patient.name)}. Press 1 to hear it.`;

export function escalationVoice({ patient, caretaker, items, critical }) {
  const what = items.length === 1 ? (critical ? 'an important dose' : 'a dose') : `${items.length} doses`;
  const detail = items.map((i) => `${clock(i.scheduledTime, caretaker.timezone)}, ${spoken(medText(i.med))}`).join('; ');
  return `${firstName(patient.name)} has not confirmed ${what}, your time: ${detail}. Press 1 to let others know you are handling it.`;
}

export function alsoMissedSms({ patient, caretaker, items }) {
  return `MediMind: ${firstName(patient.name)} has now also missed ${alertDoses(items, caretaker)}. ${ACK_HINT}`;
}

export function handledSms({ patient, acknowledger }) {
  return `MediMind: ${firstName(acknowledger.name)} is handling ${firstName(patient.name)}'s missed dose. No action needed.`;
}

export function escalationResolvedSms({ patient, count = 1 }) {
  return `MediMind update: ${firstName(patient.name)} has now confirmed the missed dose${count > 1 ? 's' : ''}. No action needed.`;
}

export function refillSms({ medication }) {
  return `MediMind: you're running low on ${medText(medication)}. Time to arrange a refill.`;
}
