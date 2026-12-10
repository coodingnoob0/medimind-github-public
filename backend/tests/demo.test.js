import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AdminLog, CaretakerAlert, DoseOccurrence, Medication, MessageLog, PatientCaretakerLink } from '../src/models/index.js';
import { generateForMedication } from '../src/services/scheduler/occurrences.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

// Demo controls: skipping ahead runs the real engine, step by step, with
// no waiting. 2026-10-01 in Vancouver (UTC-7).

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);

const REAL_TIMERS = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
  'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
];
const L = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 9, 1, h + 7, m));
};
beforeEach(() => jest.useFakeTimers({ now: L('07:00'), doNotFake: REAL_TIMERS }));
afterEach(async () => {
  jest.useRealTimers();
  await clearDb();
});

async function setup() {
  const admin = await makeUser({ isAdmin: true, accountTypes: [] }, { phone: false });
  const patient = await makeUser({ reminderPreferences: { first: 'sms', followUp: 'voice' } });
  const caretaker = await makeUser({}, { voice: true });
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretaker.user._id, initiatedBy: 'patient', status: 'approved', isPrimary: true });
  const med = await Medication.create({
    patient: patient.user._id, owner: patient.user._id, source: 'patient', name: 'Metformin', scheduleType: 'scheduled', schedule: { times: ['08:00'] },
  });
  await generateForMedication(med, patient.user, L('07:00'));
  return { admin, patient, caretaker };
}

const today = () => DoseOccurrence.findOne({ localDate: '2026-10-01' });

test('skip ahead walks a dose from first reminder to a caretaker call, with no medication names shown', async () => {
  const { admin, caretaker, patient } = await setup();
  const get = async () => (await request(app).get('/api/admin/demo').set(auth(admin.token)).expect(200)).body;
  const skip = (type, id) => request(app).post('/api/admin/demo/skip').set(auth(admin.token)).send({ type, id: String(id) }).expect(200);

  jest.setSystemTime(L('07:05'));
  let view = await get();
  expect(view.doses).toHaveLength(1);
  expect(view.doses[0]).toMatchObject({ doses: 1, state: 'scheduled', step: 'First reminder (text)' });
  expect(JSON.stringify(view)).not.toMatch(/Metformin/);

  await skip('dose', view.doses[0].id);
  expect((await today()).state).toBe('reminded');
  expect(await MessageLog.countDocuments({ tier: 'reminder_1' })).toBe(1);

  view = await get();
  expect(view.doses[0].step).toBe('Follow-up call');
  await skip('dose', view.doses[0].id);
  expect(await MessageLog.countDocuments({ tier: 'reminder_2', channel: 'voice' })).toBe(1);
  // Skipping moves the group's timeline, not the dose: the call still says 8:00.
  expect((await MessageLog.findOne({ tier: 'reminder_2' })).body).toMatch(/your 8:00 AM medication/);
  const summary = await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(patient.token)).expect(200);
  expect(new Date(summary.body.today[0].reminderAt).getTime()).toBe(L('08:00').getTime());

  view = await get();
  expect(view.doses[0].step).toMatch(/^Deadline/);
  await skip('dose', view.doses[0].id);
  expect((await today()).state).toBe('missed');
  expect(await MessageLog.countDocuments({ tier: 'escalation_1', to: caretaker.phone })).toBe(1);

  view = await get();
  expect(view.doses).toHaveLength(0);
  expect(view.alerts[0]).toMatchObject({ doses: 1, step: 'Call Test' });
  await skip('alert', view.alerts[0].id);
  expect(await MessageLog.countDocuments({ tier: 'escalation_2', channel: 'voice', to: caretaker.phone })).toBe(1);
  expect((await CaretakerAlert.findOne()).step).toBe(2);

  expect(await AdminLog.countDocuments({ action: 'demo.skip' })).toBe(4);
});

test('demo controls are admin-only, and refuse a dose that is no longer waiting', async () => {
  const { admin, patient } = await setup();
  await request(app).get('/api/admin/demo').set(auth(patient.token)).expect(403);
  const dose = await today();
  await DoseOccurrence.updateOne({ _id: dose._id }, { $set: { state: 'confirmed', nextActionAt: null } });
  await request(app).post('/api/admin/demo/skip').set(auth(admin.token)).send({ type: 'dose', id: String(dose._id) }).expect(409);
  const run = await request(app).post('/api/admin/demo/run').set(auth(admin.token)).expect(200);
  expect(run.body).toEqual({ advanced: 0, sent: 0 });
});
