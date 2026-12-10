import { jest } from '@jest/globals';
import {
  DoseOccurrence,
  Medication,
  MessageLog,
  OpsAlert,
  PatientCaretakerLink,
} from '../src/models/index.js';
import { generateForMedication } from '../src/services/scheduler/occurrences.js';
import { retimeFutureDoses } from '../src/services/scheduler/migrate.js';
import { processDueOccurrences } from '../src/services/scheduler/engine.js';
import { processOutbox, backoffMs } from '../src/services/scheduler/sender.js';
import { applyStatusUpdate, handleInboundSms } from '../src/services/scheduler/inbound.js';
import { messaging, SendError } from '../src/services/messaging/index.js';
import { localToUtc } from '../src/utils/time.js';
import { startDb, stopDb, clearDb, makeUser } from './setup.js';

beforeAll(startDb);
afterAll(stopDb);

// The scenarios run on 2026-10-01. Code that reads the real clock (queue
// timestamps, the late-confirmation window) must see that date too, or the
// tests start failing once the real date passes it. Only Date is frozen;
// real timers keep the database driver working.
const REAL_TIMERS = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
  'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
];
beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-10-01T14:00:00Z'), doNotFake: REAL_TIMERS });
});
afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await clearDb();
});

// 2026-10-01 07:00 in Vancouver (PDT, UTC-7) = 14:00Z. Dose at 08:00 local = 15:00Z.
const at = (hhmm) => new Date(`2026-10-01T${hhmm}:00Z`);
const T0 = at('14:00');

async function setup({ urgency = 'standard', patientPhone = true, meds = 1 } = {}) {
  const patient = await makeUser({}, { phone: patientPhone });
  const created = [];
  for (let i = 0; i < meds; i += 1) {
    created.push(
      await Medication.create({
        patient: patient.user._id,
        owner: patient.user._id,
        source: 'patient',
        name: `Med${i}`,
        scheduleType: 'scheduled',
        schedule: { times: ['08:00'] },
        urgency,
      }),
    );
  }
  for (const med of created) await generateForMedication(med, patient.user, T0);
  return { patient, meds: created };
}

async function deliverAll() {
  await processOutbox(new Date('2030-01-01'));
  for (const m of await MessageLog.find({ status: 'sent' })) {
    await applyStatusUpdate({ sid: m.twilioSid, status: m.channel === 'sms' ? 'delivered' : 'completed' });
  }
}

const todays = (patient) => DoseOccurrence.findOne({ patient: patient._id, localDate: '2026-10-01' });

test('generation is idempotent and uses the patient timezone', async () => {
  const { patient, meds } = await setup();
  const count = await DoseOccurrence.countDocuments();
  await generateForMedication(meds[0], patient.user, T0);
  expect(await DoseOccurrence.countDocuments()).toBe(count);
  expect((await todays(patient.user)).scheduledTime.toISOString()).toBe('2026-10-01T15:00:00.000Z');
});

test('full ladder: reminder, follow-up, miss, primary SMS+voice, secondary, acknowledge', async () => {
  const { patient } = await setup();
  const p1 = await makeUser({ timezone: 'America/Toronto' }, { voice: true });
  const p2 = await makeUser({}, { voice: true });
  const sec = await makeUser();
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: p1.user._id, initiatedBy: 'patient', status: 'approved', isPrimary: true });
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: p2.user._id, initiatedBy: 'patient', status: 'approved', isPrimary: true });
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: sec.user._id, initiatedBy: 'patient', status: 'approved' });

  await processDueOccurrences(at('15:00'));
  let occ = await todays(patient.user);
  expect(occ.state).toBe('reminded');
  const r1 = await MessageLog.find({ tier: 'reminder_1' });
  expect(r1).toHaveLength(1);
  expect(r1[0].body).toBe('MediMind: Time for your 8:00 AM PDT medication: Med0. Reply 1 if you took it, 2 to remind you in 10 min, 3 if you skipped it.');
  await deliverAll();

  // Running the same tick again sends nothing new.
  await processDueOccurrences(at('15:00'));
  expect(await MessageLog.countDocuments()).toBe(1);

  await processDueOccurrences(at('15:20'));
  expect(await MessageLog.countDocuments({ tier: 'reminder_2', channel: 'voice' })).toBe(1);
  await deliverAll();

  await processDueOccurrences(at('16:00'));
  occ = await todays(patient.user);
  expect(occ.state).toBe('missed');
  expect(occ.escalation.status).toBe('active');
  const step1 = await MessageLog.find({ tier: 'escalation_1' });
  expect(step1.map((m) => m.to).sort()).toEqual([p1.phone, p2.phone].sort());
  // Each caretaker sees the time in their own timezone.
  expect(step1.find((m) => m.to === p1.phone).body).toMatch(/11:00 AM EDT/);
  expect(step1.find((m) => m.to === p2.phone).body).toMatch(/8:00 AM PDT/);
  await deliverAll();

  await processDueOccurrences(at('16:15'));
  expect(await MessageLog.countDocuments({ tier: 'escalation_2', channel: 'voice' })).toBe(2);
  await processDueOccurrences(at('16:30'));
  const step3 = await MessageLog.find({ tier: 'escalation_3' });
  expect(step3.map((m) => m.to)).toEqual([sec.phone]);

  const reply = await handleInboundSms({ from: sec.phone, body: 'ok' });
  expect(reply).toMatch(/acknowledged/);
  occ = await todays(patient.user);
  expect(occ.escalation.status).toBe('acknowledged');
  const before = await MessageLog.countDocuments();
  await processDueOccurrences(at('17:00'));
  expect(await MessageLog.countDocuments()).toBe(before);
});

test('no caretakers: a miss is recorded without escalation', async () => {
  const { patient } = await setup();
  await processDueOccurrences(at('15:00'));
  await deliverAll();
  await processDueOccurrences(at('15:20'));
  await processDueOccurrences(at('16:00'));
  const occ = await todays(patient.user);
  expect(occ.state).toBe('missed');
  expect(occ.escalation.status).toBe('none');
});

test('reminders that never reached the patient become delivery_failed, not missed, and never escalate', async () => {
  const { patient } = await setup();
  const caretaker = await makeUser();
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretaker.user._id, initiatedBy: 'patient', status: 'approved', isPrimary: true });

  await processDueOccurrences(at('15:00'));
  await processOutbox(at('15:00'));
  const sent = await MessageLog.findOne({ tier: 'reminder_1' });
  await applyStatusUpdate({ sid: sent.twilioSid, status: 'undelivered', errorCode: '30003' });
  await processDueOccurrences(at('15:20'));
  await processOutbox(at('15:20'));
  const call = await MessageLog.findOne({ tier: 'reminder_2' });
  await applyStatusUpdate({ sid: call.twilioSid, status: 'failed' });

  await processDueOccurrences(at('16:00'));
  const occ = await todays(patient.user);
  expect(occ.state).toBe('delivery_failed');
  expect(occ.deliveryFailureReason).toBe('send_failed');
  expect(await MessageLog.countDocuments({ kind: 'escalation' })).toBe(0);
  expect(await OpsAlert.countDocuments({ kind: 'delivery_failed' })).toBe(1);
});

test('a patient with no verified phone gets delivery_failed (no_channel), nothing is sent', async () => {
  const { patient } = await setup({ patientPhone: false });
  await processDueOccurrences(at('15:00'));
  const occ = await todays(patient.user);
  expect(occ.state).toBe('delivery_failed');
  expect(occ.deliveryFailureReason).toBe('no_channel');
  expect(await MessageLog.countDocuments()).toBe(0);
});

test('unverified phones receive nothing', async () => {
  const { patient } = await setup();
  patient.user.channels.find((c) => c.kind === 'phone').verificationStatus = 'unverified';
  await patient.user.save();
  await processDueOccurrences(at('15:00'));
  expect(await MessageLog.countDocuments()).toBe(0);
});

test('YES by SMS confirms; a late YES resolves the escalation and updates caretakers', async () => {
  const { patient } = await setup();
  const caretaker = await makeUser();
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretaker.user._id, initiatedBy: 'patient', status: 'approved', isPrimary: true });
  await processDueOccurrences(at('15:00'));
  await deliverAll();
  await processDueOccurrences(at('15:20'));
  await deliverAll();
  await processDueOccurrences(at('16:00'));
  expect((await todays(patient.user)).state).toBe('missed');

  const reply = await handleInboundSms({ from: patient.phone, body: 'Yes' });
  expect(reply).toMatch(/late/);
  const occ = await todays(patient.user);
  expect(occ.state).toBe('confirmed');
  expect(occ.late).toBe(true);
  expect(occ.escalation.status).toBe('resolved');
  expect(await MessageLog.countDocuments({ kind: 'escalation_update', to: caretaker.phone })).toBe(1);
});

test('snooze pushes the deadline and sends a snooze reminder', async () => {
  const { patient } = await setup();
  await processDueOccurrences(at('15:00'));
  await deliverAll();
  await handleInboundSms({ from: patient.phone, body: 'snooze' });
  let occ = await todays(patient.user);
  expect(occ.state).toBe('snoozed');
  const until = occ.snoozedUntil;
  await processDueOccurrences(new Date(until.getTime() + 1000));
  occ = await todays(patient.user);
  expect(occ.state).toBe('reminded');
  expect(await MessageLog.countDocuments({ tier: 'snooze_1' })).toBe(1);
});

test('doses at the same time share one reminder', async () => {
  const { patient } = await setup({ meds: 3 });
  await processDueOccurrences(at('15:00'));
  const msgs = await MessageLog.find({ tier: 'reminder_1' });
  expect(msgs).toHaveLength(1);
  expect(msgs[0].body).toMatch(/medications: Med0, Med1, Med2\. Reply 1 if you took all/);
  expect(await DoseOccurrence.countDocuments({ patient: patient.user._id, state: 'reminded' })).toBe(3);
  await deliverAll();
  await handleInboundSms({ from: patient.phone, body: 'YES' });
  expect(await DoseOccurrence.countDocuments({ patient: patient.user._id, state: 'confirmed' })).toBe(3);
});

test('transient send failures retry with backoff; permanent ones fail fast and alert', async () => {
  await setup();
  await processDueOccurrences(at('15:00'));
  const spy = jest.spyOn(messaging, 'sendSms').mockRejectedValueOnce(new SendError('timeout', { code: '20500', permanent: false }));
  await processOutbox(at('15:00'));
  let log = await MessageLog.findOne({ tier: 'reminder_1' });
  expect(log.status).toBe('queued');
  expect(log.nextAttemptAt.getTime()).toBe(at('15:00').getTime() + backoffMs(1));

  spy.mockRejectedValueOnce(new SendError('invalid number', { code: '21211', permanent: true }));
  await processOutbox(new Date(log.nextAttemptAt.getTime() + 1));
  log = await MessageLog.findOne({ tier: 'reminder_1' });
  expect(log.status).toBe('failed');
  expect(log.errorCode).toBe('21211');
  expect(await OpsAlert.countDocuments({ kind: 'send_failed' })).toBe(1);
});

test('status updates never move backwards', async () => {
  await setup();
  await processDueOccurrences(at('15:00'));
  await processOutbox(at('15:00'));
  const log = await MessageLog.findOne();
  await applyStatusUpdate({ sid: log.twilioSid, status: 'delivered' });
  await applyStatusUpdate({ sid: log.twilioSid, status: 'sent' });
  expect((await MessageLog.findById(log._id)).status).toBe('delivered');
});

test('DST: wall-clock times are recomputed per date', () => {
  // 08:00 in Toronto is 12:00Z in summer (EDT) and 13:00Z in winter (EST).
  expect(localToUtc('2026-10-31', '08:00', 'America/Toronto').toISOString()).toBe('2026-10-31T12:00:00.000Z');
  expect(localToUtc('2026-11-01', '08:00', 'America/Toronto').toISOString()).toBe('2026-11-01T13:00:00.000Z');
  // 02:30 doesn't exist on spring-forward day; it moves forward an hour.
  expect(localToUtc('2026-03-08', '02:30', 'America/Toronto').toISOString()).toBe('2026-03-08T07:30:00.000Z');
});

test('British Columbia stays on UTC-7 from November 2026 (needs current timezone data, Node 24)', () => {
  // Older Node versions still switch Vancouver to PST, which puts every BC
  // reminder an hour late.
  expect(localToUtc('2026-11-01', '08:00', 'America/Vancouver').toISOString()).toBe('2026-11-01T15:00:00.000Z');
  expect(localToUtc('2027-01-15', '08:00', 'America/Vancouver').toISOString()).toBe('2027-01-15T15:00:00.000Z');
});

test('doses stored under older timezone rules are moved to the right time on start', async () => {
  const { patient } = await setup();
  const occ = await todays(patient.user);
  // As if computed an hour off (old rules); retiming puts it back.
  await DoseOccurrence.updateOne({ _id: occ._id }, { $set: { scheduledTime: at('16:00'), nextActionAt: at('16:00'), lateUntil: new Date(occ.lateUntil.getTime() + 3600e3) } });
  await retimeFutureDoses(T0);
  const fixed = await todays(patient.user);
  expect(fixed.scheduledTime).toEqual(at('15:00'));
  expect(fixed.nextActionAt).toEqual(at('15:00'));
  expect(fixed.lateUntil).toEqual(occ.lateUntil);
});
