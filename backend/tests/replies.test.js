import { jest } from '@jest/globals';
import request from 'supertest';
import twilio from 'twilio';
import { createApp } from '../src/app.js';
import {
  AuditEvent,
  CaretakerAlert,
  DoseChange,
  DoseOccurrence,
  InboundMessage,
  Medication,
  MessageLog,
  OpsAlert,
  PatientCaretakerLink,
  Prompt,
} from '../src/models/index.js';
import { generateForMedication } from '../src/services/scheduler/occurrences.js';
import { processDueOccurrences } from '../src/services/scheduler/engine.js';
import { processOutbox } from '../src/services/scheduler/sender.js';
import { applyStatusUpdate, handleInboundSms, handleGather, callAnswered } from '../src/services/scheduler/inbound.js';
import { notifyUpcomingDoses } from '../src/services/scheduler/upcoming.js';
import { confirmDose } from '../src/services/doses.js';
import { notify } from '../src/services/notify.js';
import { Notification } from '../src/models/Notification.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

// Reply handling, grouping and caretaker alerts as designed in
// docs/reminder-workflow-spec.md. Every scenario runs on 2026-10-01 in
// Vancouver (PDT, UTC-7); the clock is set to each step's time.

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);

const REAL_TIMERS = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
  'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
];
beforeEach(() => jest.useFakeTimers({ now: L('07:00'), doNotFake: REAL_TIMERS }));
afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await clearDb();
});

// Local Vancouver time on 2026-10-01 -> UTC Date.
function L(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 9, 1, h + 7, m));
}

async function step(hhmm) {
  const now = L(hhmm);
  jest.setSystemTime(now);
  await processDueOccurrences(now);
  return now;
}

// Sends what's due and reports it delivered (calls: answered).
async function deliver(hhmm) {
  const now = L(hhmm);
  jest.setSystemTime(now);
  await processOutbox(now);
  for (const m of await MessageLog.find({ status: 'sent' })) {
    await applyStatusUpdate({ sid: m.twilioSid, status: m.channel === 'sms' ? 'delivered' : 'completed' });
  }
}

async function reply(from, body, hhmm) {
  const now = L(hhmm);
  jest.setSystemTime(now);
  return handleInboundSms({ from, body, now });
}

async function patientWith(meds, overrides = {}) {
  const patient = await makeUser(overrides);
  const created = [];
  for (const m of meds) {
    created.push(
      await Medication.create({
        patient: patient.user._id,
        owner: patient.user._id,
        source: 'patient',
        scheduleType: 'scheduled',
        ...m,
        schedule: { times: m.times },
      }),
    );
  }
  for (const med of created) await generateForMedication(med, patient.user, L('07:00'));
  return { patient, meds: created };
}

async function dose(name, localTime) {
  const med = await Medication.findOne({ name });
  return DoseOccurrence.findOne({ medication: med._id, localDate: '2026-10-01', ...(localTime ? { localTime } : {}) });
}

async function linkCaretaker(patient, options = {}, { voice = false } = {}) {
  const caretaker = await makeUser({}, { voice });
  await PatientCaretakerLink.create({
    patient: patient.user._id,
    caretaker: caretaker.user._id,
    initiatedBy: 'patient',
    status: 'approved',
    isPrimary: true,
    ...options,
  });
  return caretaker;
}

const MET = { name: 'Metformin', strength: '500 mg' };
const LIS = { name: 'Lisinopril', strength: '10 mg' };
const UNDO_HINT = 'Reply UNDO within 10 min to change this.';

describe('grouping', () => {
  test('doses within 30 minutes share a reminder; exact-time and later doses get their own', async () => {
    const { patient } = await patientWith([
      { ...MET, times: ['08:00'] },
      { ...LIS, times: ['08:25'] },
      { name: 'Levothyroxine', strength: '50 mcg', times: ['08:15'], exactTime: true },
      { name: 'Atorvastatin', times: ['08:45'] },
    ]);
    // The "due soon" notice plans the same groups the engine sends.
    jest.setSystemTime(L('07:46'));
    await notifyUpcomingDoses(L('07:46'));
    const soon = await Notification.find({ user: patient.user._id, kind: 'dose_upcoming' });
    expect(soon.map((n) => n.title)).toEqual(['Metformin, Lisinopril']);

    await step('08:00');
    const first = await MessageLog.find({ tier: 'reminder_1' });
    expect(first).toHaveLength(1);
    expect(first[0].body).toBe(
      'MediMind: Time for your 8:00 AM PDT medications: Metformin 500 mg, Lisinopril 10 mg (8:25 AM). ' +
        'Reply 1 if you took all, 2 to remind you in 10 min, 3 if you skipped or took only some.',
    );
    const lis = await dose('Lisinopril');
    expect(lis.state).toBe('reminded');
    expect(lis.scheduledTime).toEqual(L('08:25')); // keeps its own time
    expect(lis.deadlineAt).toEqual(L('09:25')); // deadline from the latest dose in the group

    await step('08:15');
    await step('08:45');
    const bodies = (await MessageLog.find({ tier: 'reminder_1' }).sort({ createdAt: 1 })).map((m) => m.body);
    expect(bodies).toHaveLength(3);
    expect(bodies[1]).toMatch(/medication: Levothyroxine 50 mcg\./);
    expect(bodies[2]).toMatch(/medication: Atorvastatin\./);
  });

  test('a text label replaces the name; the late window stops at the next dose of the same medication', async () => {
    await patientWith([{ ...MET, textLabel: 'sugar pill', times: ['08:00', '20:00'] }]);
    for (const t of ['08:00', '08:20']) {
      await step(t);
      await deliver(t);
    }
    expect((await MessageLog.findOne({ tier: 'reminder_1' })).body).toMatch(/medication: sugar pill\./);
    await step('09:00');
    const morning = await dose('Metformin', '08:00');
    expect(morning.state).toBe('missed');
    expect(morning.lateUntil).toEqual(L('20:00'));
    await expect(confirmDose(morning._id, { actorId: morning.patient, channel: 'web', now: L('20:30') })).rejects.toMatchObject({ status: 409 });
    expect((await confirmDose(morning._id, { actorId: morning.patient, channel: 'web', now: L('19:30') })).after.late).toBe(true);
  });
});

describe('text replies', () => {
  test('"1" records every dose in the reminder by name; UNDO puts them back', async () => {
    const { patient } = await patientWith([
      { ...MET, times: ['08:00'], supply: { quantityOnHand: 10, unitsPerDose: 1 } },
      { ...LIS, times: ['08:00'] },
    ]);
    await step('08:00');
    await deliver('08:00');

    expect(await reply(patient.phone, 'no', '08:04')).toBe(
      "MediMind: Sorry, I didn't understand. Reply 1 if you took all, 2 to remind you in 10 min, 3 if you skipped or took only some.",
    );
    expect(await reply(patient.phone, 'Yes!', '08:05')).toBe(
      `MediMind: Recorded as taken: Metformin 500 mg (8:00 AM), Lisinopril 10 mg (8:00 AM).\n${UNDO_HINT}`,
    );
    expect((await dose('Metformin')).state).toBe('confirmed');
    expect((await Medication.findOne({ name: 'Metformin' })).supply.quantityOnHand).toBe(9);

    const undone = await reply(patient.phone, 'undo', '08:07');
    expect(undone).toMatch(/^MediMind: Undone: .*Metformin 500 mg.* are back to not confirmed\.$/);
    expect((await dose('Metformin')).state).toBe('reminded');
    expect((await dose('Lisinopril')).state).toBe('reminded');
    expect((await Medication.findOne({ name: 'Metformin' })).supply.quantityOnHand).toBe(10);

    // The question is open again, and UNDO only works for 10 minutes.
    expect(await reply(patient.phone, '1', '08:10')).toMatch(/^MediMind: Recorded as taken/);
    expect(await reply(patient.phone, 'undo', '08:25')).toMatch(/nothing to undo/);
    expect((await dose('Metformin')).state).toBe('confirmed');
  });

  test('"2" snoozes; "3" asks one medication at a time and the summary can be undone as a whole', async () => {
    const { patient } = await patientWith([{ ...MET, times: ['08:00'] }, { ...LIS, times: ['08:00'] }, { name: 'Aspirin', times: ['08:00'] }]);
    await step('08:00');
    await deliver('08:00');
    expect(await reply(patient.phone, '2', '08:02')).toBe("MediMind: OK, we'll remind you again in 10 minutes.");
    expect((await dose('Metformin')).state).toBe('snoozed');
    await step('08:12');
    await deliver('08:12');

    expect(await reply(patient.phone, '3', '08:13')).toBe('MediMind: Did you take Metformin 500 mg (8:00 AM)? Reply 1 = yes, 2 = no.');
    expect(await reply(patient.phone, 'maybe', '08:13')).toBe(
      "MediMind: Sorry, I didn't understand. Did you take Metformin 500 mg (8:00 AM)? Reply 1 = yes, 2 = no.",
    );
    expect(await reply(patient.phone, 'yes', '08:14')).toBe('MediMind: Did you take Lisinopril 10 mg (8:00 AM)? Reply 1 = yes, 2 = no.');
    expect(await reply(patient.phone, '2', '08:14')).toBe('MediMind: Did you take Aspirin (8:00 AM)? Reply 1 = yes, 2 = no.');
    expect(await reply(patient.phone, '1', '08:15')).toBe(
      `MediMind: Recorded: Metformin 500 mg taken, Lisinopril 10 mg not taken, Aspirin taken.\n${UNDO_HINT}`,
    );
    expect([(await dose('Metformin')).state, (await dose('Lisinopril')).state, (await dose('Aspirin')).state]).toEqual(['confirmed', 'skipped', 'confirmed']);

    await reply(patient.phone, 'UNDO', '08:16');
    expect([(await dose('Metformin')).state, (await dose('Lisinopril')).state, (await dose('Aspirin')).state]).toEqual(['reminded', 'reminded', 'reminded']);
  });

  test('more than four medications: one numbered list', async () => {
    const names = ['A1', 'B2', 'C3', 'D4', 'E5'];
    const { patient } = await patientWith(names.map((name) => ({ name, times: ['08:00'] })));
    await step('08:00');
    await deliver('08:00');
    expect(await reply(patient.phone, '3', '08:05')).toBe(
      'MediMind: Which did you take? Reply with the numbers, e.g. 1 3, or NO if none.\n1 A1 (8:00 AM)\n2 B2 (8:00 AM)\n3 C3 (8:00 AM)\n4 D4 (8:00 AM)\n5 E5 (8:00 AM)',
    );
    expect(await reply(patient.phone, '1 9', '08:06')).toMatch(/^MediMind: Sorry, I didn't understand\./);
    expect(await reply(patient.phone, '1, 3', '08:06')).toBe(
      `MediMind: Recorded: A1 taken, B2 not taken, C3 taken, D4 not taken, E5 not taken.\n${UNDO_HINT}`,
    );
  });

  test('a late reply is recorded on the latest reminder, then MediMind asks about the earlier dose', async () => {
    const { patient } = await patientWith([{ ...MET, times: ['08:00'] }, { ...LIS, times: ['12:00'] }]);
    for (const t of ['08:00', '08:20']) {
      await step(t);
      await deliver(t);
    }
    await step('09:00');
    for (const t of ['12:00', '12:20']) {
      await step(t);
      await deliver(t);
    }
    await step('13:00');
    expect((await dose('Metformin')).state).toBe('missed');
    expect((await dose('Lisinopril')).state).toBe('missed');

    expect(await reply(patient.phone, '1', '14:00')).toBe(
      'MediMind: Recorded as taken: Lisinopril 10 mg (12:00 PM, late).\n' +
        `${UNDO_HINT}\n` +
        'Your 8:00 AM Metformin 500 mg is still not confirmed. Did you take it earlier today? Reply 1 = yes, 2 = no.\n' +
        'Not sure what to do about a missed dose? Ask your pharmacist.',
    );
    expect(await reply(patient.phone, '2', '14:01')).toBe(`MediMind: Recorded: Metformin 500 mg not taken.\n${UNDO_HINT}`);
    const met = await dose('Metformin');
    expect(met.state).toBe('missed');
    expect(met.patientReport).toBe('not_taken');
    // Asked once only.
    expect(await reply(patient.phone, '1', '14:05')).toMatch(/nothing waiting/);
  });

  test('two "1" texts at the same moment record one confirmation', async () => {
    const { patient } = await patientWith([{ ...MET, times: ['08:00'], supply: { quantityOnHand: 10, unitsPerDose: 1 } }]);
    await step('08:00');
    await deliver('08:00');
    const replies = await Promise.all([reply(patient.phone, '1', '08:05'), reply(patient.phone, '1', '08:05')]);
    expect(replies.filter((r) => /Recorded as taken/.test(r))).toHaveLength(1);
    expect((await Medication.findOne({ name: 'Metformin' })).supply.quantityOnHand).toBe(9);
    expect(await AuditEvent.countDocuments({ action: 'dose.confirmed' })).toBe(1);
  });

  test('unknown numbers get one reply a day; Twilio keywords and floods get none', async () => {
    expect(await reply('+16045550999', 'hi', '08:00')).toBe("MediMind: this number isn't linked to a MediMind account.");
    expect(await reply('+16045550999', 'hello?', '08:05')).toBeNull();
    const { patient } = await patientWith([]);
    expect(await reply(patient.phone, 'STOP', '08:06')).toBeNull();
    for (let i = 0; i < 19; i += 1) await reply(patient.phone, 'hello', '08:10');
    expect(await reply(patient.phone, 'hello', '08:11')).toBeNull();
    expect(await InboundMessage.countDocuments({ from: patient.phone, outcome: 'rate_limited' })).toBe(1);
    expect(await OpsAlert.countDocuments({ kind: 'inbound_rate_limited' })).toBe(1);
  });

  test('a reminder waits while the patient answers questions; a critical one does not', async () => {
    const { patient } = await patientWith([
      { ...MET, times: ['08:00'] },
      { ...LIS, times: ['08:00'] },
      { name: 'Aspirin', times: ['08:40'] },
      { name: 'Warfarin', strength: '5 mg', times: ['08:45'], urgency: 'critical', exactTime: true },
    ]);
    await step('08:00');
    await deliver('08:00');
    await reply(patient.phone, '3', '08:38');
    await step('08:40');
    expect(await MessageLog.countDocuments({ tier: 'reminder_1', body: /Aspirin/ })).toBe(0);
    expect((await dose('Aspirin')).nextActionAt).toEqual(L('08:48'));
    // "1" still answers the question that was asked, not the held reminder.
    expect(await reply(patient.phone, '1', '08:41')).toBe('MediMind: Did you take Lisinopril 10 mg (8:00 AM)? Reply 1 = yes, 2 = no.');

    // The critical reminder goes out on time and closes the open question.
    await step('08:45');
    await deliver('08:45');
    expect(await MessageLog.countDocuments({ tier: 'reminder_1', body: /Warfarin/ })).toBe(1);
    expect(await reply(patient.phone, '1', '08:46')).toBe(`MediMind: Recorded as taken: Warfarin 5 mg (8:45 AM).\n${UNDO_HINT}`);
    expect((await dose('Lisinopril')).state).toBe('reminded');

    await step('08:48');
    expect(await MessageLog.countDocuments({ tier: 'reminder_1', body: /Aspirin/ })).toBe(1);
  });
});

describe('engine and replies at the same moment', () => {
  test('a confirmation that lands while the dose is being marked missed wins; caretakers are not alerted', async () => {
    const { patient } = await patientWith([{ ...MET, times: ['08:00'] }]);
    await linkCaretaker(patient);
    for (const t of ['08:00', '08:20']) {
      await step(t);
      await deliver(t);
    }
    const occ = await dose('Metformin');
    const exists = MessageLog.exists.bind(MessageLog);
    jest.spyOn(MessageLog, 'exists').mockImplementationOnce(async (...args) => {
      await confirmDose(occ._id, { actorId: patient.user._id, channel: 'web', now: L('09:00') });
      return exists(...args);
    });
    await step('09:00');
    expect((await dose('Metformin')).state).toBe('confirmed');
    expect(await CaretakerAlert.countDocuments()).toBe(0);
    expect(await MessageLog.countDocuments({ kind: 'escalation' })).toBe(0);
  });
});

describe('caretaker alerts', () => {
  test('one alert per patient: a second miss updates it, OK tells the others, a late confirmation resolves it after the UNDO window', async () => {
    const { patient } = await patientWith([{ ...MET, times: ['08:00'] }, { ...LIS, times: ['08:31'] }]);
    const jordan = await linkCaretaker(patient, {}, { voice: true });
    const priya = await linkCaretaker(patient, { isPrimary: false });
    for (const t of ['08:00', '08:20', '08:31', '08:51']) {
      await step(t);
      await deliver(t);
    }
    await step('09:00');
    const first = await MessageLog.find({ tier: 'escalation_1' });
    expect(first.map((m) => m.to)).toEqual([jordan.phone]);
    expect(first[0].body).toBe(
      "MediMind: Test hasn't confirmed the dose due at 8:00 AM PDT (your time): Metformin 500 mg. Reply OK to let others know you're handling it.",
    );
    await deliver('09:00');
    await step('09:15');
    expect(await MessageLog.countDocuments({ tier: 'escalation_2', channel: 'voice' })).toBe(1);
    await step('09:30');
    expect((await MessageLog.findOne({ tier: 'escalation_3' })).to).toBe(priya.phone);
    await deliver('09:30');

    // Lisinopril is missed while the alert is still running: it joins it.
    await step('09:31');
    expect(await CaretakerAlert.countDocuments()).toBe(1);
    expect(await MessageLog.countDocuments({ tier: 'escalation_1' })).toBe(1); // no second ladder
    const also = await MessageLog.find({ tier: 'also_missed' });
    expect(also.map((m) => m.to).sort()).toEqual([jordan.phone, priya.phone].sort());
    expect(also[0].body).toMatch(/has now also missed the dose due at 8:31 AM PDT \(your time\): Lisinopril 10 mg/);
    await deliver('09:31');

    // A digit never acknowledges an alert by text; OK does.
    expect(await reply(jordan.phone, '1', '09:34')).toMatch(/nothing waiting/);
    expect(await reply(jordan.phone, 'ok', '09:35')).toBe(
      "MediMind: Thanks. You've acknowledged Test's missed dose. Others have been told you're handling it.",
    );
    expect((await CaretakerAlert.findOne()).status).toBe('acknowledged');
    expect((await MessageLog.findOne({ tier: 'handled', to: priya.phone })).body).toBe(
      "MediMind: Test is handling Test's missed dose. No action needed.",
    );
    expect((await dose('Metformin')).escalation.status).toBe('acknowledged');
    expect(await reply(priya.phone, 'ok', '09:36')).toMatch(/alert was already handled by Test/);
    await step('10:00');
    expect(await MessageLog.countDocuments({ kind: 'escalation' })).toBe(3); // the ladder stopped

    // The patient confirms both late; the "confirmed" text waits 10 minutes.
    expect(await reply(patient.phone, '1', '10:00')).toMatch(/Lisinopril 10 mg \(8:31 AM, late\)[\s\S]*Your 8:00 AM Metformin 500 mg is still not confirmed/);
    await reply(patient.phone, '1', '10:01');
    const resolved = await MessageLog.find({ tier: 'resolved' });
    expect(resolved).toHaveLength(2);
    expect(resolved[0].nextAttemptAt).toEqual(L('10:11'));
    expect((await CaretakerAlert.findOne()).status).toBe('resolved');

    // UNDO before then: the alert goes back and the texts are cancelled.
    await reply(patient.phone, 'undo', '10:03');
    expect((await dose('Metformin')).state).toBe('missed');
    expect((await CaretakerAlert.findOne()).status).toBe('acknowledged');
    expect(await MessageLog.countDocuments({ tier: 'resolved', status: 'canceled' })).toBe(2);
  });

  test('someone who is both a patient and a caretaker: "1" answers their own reminder, OK the alert', async () => {
    const { patient: mom } = await patientWith([{ ...MET, times: ['08:00'] }]);
    const jordan = await linkCaretaker(mom);
    const own = await Medication.create({
      patient: jordan.user._id, owner: jordan.user._id, source: 'patient', name: 'Vitamin D', scheduleType: 'scheduled', schedule: { times: ['09:00'] },
    });
    await generateForMedication(own, jordan.user, L('07:00'));
    for (const t of ['08:00', '08:20']) {
      await step(t);
      await deliver(t);
    }
    await step('09:00'); // mom's dose missed + alert to Jordan, and Jordan's own reminder
    await deliver('09:00');
    expect(await reply(jordan.phone, '1', '09:05')).toBe(`MediMind: Recorded as taken: Vitamin D (9:00 AM).\n${UNDO_HINT}`);
    expect((await CaretakerAlert.findOne()).status).toBe('open');
    expect(await reply(jordan.phone, 'OK', '09:06')).toMatch(/acknowledged Test's missed dose/);
  });
});

describe('calls', () => {
  test('nothing is said about medications before a keypress; 3 asks one at a time; UNDO by text', async () => {
    const { patient } = await patientWith([{ ...MET, times: ['08:00'] }, { ...LIS, times: ['08:00'] }], {
      reminderPreferences: { first: 'voice', followUp: 'voice' },
    });
    await step('08:00');
    await deliver('08:00');
    const call = await MessageLog.findOne({ tier: 'reminder_1', channel: 'voice' });

    const intro = await callAnswered(call.id);
    expect(intro).toMatchObject({ say: 'Hello, this is MediMind with your medication reminder. Press 1 to hear it.', gather: true });
    const menu = await handleGather({ logId: call.id, digits: '1' });
    expect(menu.say).toMatch(/^It's time for your 8:00 AM medications: Metformin 500 milligrams and Lisinopril 10 milligrams\. Press 1 if you took all of them\./);
    expect((await handleGather({ logId: call.id, digits: '3' })).say).toBe('Metformin 500 milligrams. Press 1 if you took it, 2 if you did not.');
    expect((await handleGather({ logId: call.id, digits: '1' })).say).toBe('Lisinopril 10 milligrams. Press 1 if you took it, 2 if you did not.');
    const done = await handleGather({ logId: call.id, digits: '2' });
    expect(done).toEqual({
      say: 'Thank you. Metformin 500 milligrams recorded as taken. Lisinopril 10 milligrams recorded as not taken. To change this, reply UNDO to our text within 10 minutes, or use the app. Goodbye.',
      gather: false,
    });
    expect((await dose('Metformin')).state).toBe('confirmed');
    expect((await dose('Lisinopril')).state).toBe('skipped');
    expect((await MessageLog.findById(call._id)).keypressAt).toBeTruthy();

    jest.setSystemTime(L('08:05'));
    await handleInboundSms({ from: patient.phone, body: 'undo', now: L('08:05') });
    expect((await dose('Metformin')).state).toBe('reminded');
    expect(await DoseChange.countDocuments({ channel: 'voice', undoneAt: { $ne: null } })).toBe(1);
  });

  test('the same key pressed at two different questions is not treated as a redelivery', async () => {
    await patientWith([{ ...MET, times: ['08:00'] }], { reminderPreferences: { first: 'voice', followUp: 'voice' } });
    await step('08:00');
    await processOutbox(L('08:00'));
    const call = await MessageLog.findOne({ channel: 'voice' });
    const press = async (n, digits) => {
      const url = `http://localhost:4000/api/webhooks/twilio/voice/gather?log=${call.id}&n=${n}`;
      const params = { CallSid: 'CAtest1', Digits: digits };
      const signature = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN, url, params);
      return request(app).post(`/api/webhooks/twilio/voice/gather?log=${call.id}&n=${n}`).set('X-Twilio-Signature', signature).type('form').send(params);
    };
    jest.setSystemTime(L('08:01'));
    expect((await press(1, '1')).text).toMatch(/It's time for your 8:00 AM medication: Metformin 500 milligrams/);
    expect((await press(2, '1')).text).toMatch(/recorded as taken/);
    expect((await press(2, '1')).text).toMatch(/Thank you\. Goodbye\./); // Twilio redelivering the same press
    expect((await dose('Metformin')).state).toBe('confirmed');
  });
});

describe('in-app notifications can be cleared', () => {
  test('clear one, clear all; a cleared notice never comes back', async () => {
    const user = await makeUser();
    await notify(user.user._id, { kind: 'refill_low', title: 'Running low on Metformin', dedupKey: 'refill:a' });
    await notify(user.user._id, { kind: 'dose_upcoming', title: 'Metformin', dedupKey: 'upcoming:b' });
    let list = (await request(app).get('/api/notifications').set(auth(user.token))).body;
    expect(list.items).toHaveLength(2);
    expect(list.unread).toBe(2);

    const upcoming = list.items.find((n) => n.kind === 'dose_upcoming');
    await request(app).post(`/api/notifications/${upcoming.id}/clear`).set(auth(user.token)).expect(204);
    await notify(user.user._id, { kind: 'dose_upcoming', title: 'Metformin', dedupKey: 'upcoming:b' });
    list = (await request(app).get('/api/notifications').set(auth(user.token))).body;
    expect(list.items.map((n) => n.kind)).toEqual(['refill_low']);
    expect(list.unread).toBe(1);

    const other = await makeUser();
    await request(app).post(`/api/notifications/${list.items[0].id}/clear`).set(auth(other.token)).expect(204);
    expect((await request(app).get('/api/notifications').set(auth(user.token))).body.items).toHaveLength(1);

    await request(app).post('/api/notifications/clear-all').set(auth(user.token)).expect(204);
    list = (await request(app).get('/api/notifications').set(auth(user.token))).body;
    expect(list).toEqual({ unread: 0, items: [] });
    expect(await Notification.countDocuments({ user: user.user._id })).toBe(2);
    expect(await Prompt.countDocuments()).toBe(0);
  });
});
