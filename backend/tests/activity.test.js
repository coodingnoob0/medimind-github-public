import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  AuditEvent,
  Medication,
  MessageLog,
  Notification,
  PatientCaretakerLink,
} from '../src/models/index.js';
import { generateForMedication } from '../src/services/scheduler/occurrences.js';
import { processDueOccurrences } from '../src/services/scheduler/engine.js';
import { processOutbox } from '../src/services/scheduler/sender.js';
import { applyStatusUpdate, handleInboundSms } from '../src/services/scheduler/inbound.js';
import { notifyUpcomingDoses } from '../src/services/scheduler/upcoming.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

// 08:00 Vancouver on 2026-10-01 = 15:00Z
const at = (hhmm) => new Date(`2026-10-01T${hhmm}:00Z`);

async function patientWithMeds(names = ['Metformin'], extra = {}) {
  const patient = await makeUser();
  const meds = [];
  for (const name of names) {
    const med = await Medication.create({
      patient: patient.user._id,
      owner: patient.user._id,
      source: 'patient',
      name,
      scheduleType: 'scheduled',
      schedule: { times: ['08:00'] },
      ...extra,
    });
    await generateForMedication(med, patient.user, at('14:00'));
    meds.push(med);
  }
  return { patient, meds };
}

async function deliver() {
  await processOutbox(new Date('2030-01-01'));
  for (const m of await MessageLog.find({ status: 'sent' })) {
    await applyStatusUpdate({ sid: m.twilioSid, status: m.channel === 'sms' ? 'delivered' : 'completed' });
  }
}

describe('in-app notifications', () => {
  test('one "due soon" notice per slot, 15 minutes ahead, only once', async () => {
    const { patient } = await patientWithMeds(['Metformin', 'Vitamin D']);
    expect(await notifyUpcomingDoses(at('14:40'))).toBe(0);
    expect(await notifyUpcomingDoses(at('14:46'))).toBe(1);
    await notifyUpcomingDoses(at('14:50'));
    const notes = await Notification.find({ user: patient.user._id, kind: 'dose_upcoming' });
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('Metformin, Vitamin D');
    expect(notes[0].data.at.toISOString()).toBe('2026-10-01T15:00:00.000Z');

    const res = await request(app).get('/api/notifications').set(auth(patient.token));
    expect(res.body.unread).toBe(1);
    await request(app).post(`/api/notifications/${res.body.items[0].id}/read`).set(auth(patient.token)).expect(204);
    expect((await request(app).get('/api/notifications').set(auth(patient.token))).body.unread).toBe(0);
  });

  test('a missed dose notifies the patient and every approved caretaker, not only the escalated ones', async () => {
    const { patient } = await patientWithMeds();
    const reachable = await makeUser();
    const noPhone = await makeUser({}, { phone: false });
    for (const c of [reachable, noPhone]) {
      await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: c.user._id, initiatedBy: 'patient', status: 'approved' });
    }
    await processDueOccurrences(at('15:00'));
    await deliver();
    await processDueOccurrences(at('15:20'));
    await processDueOccurrences(at('16:00'));
    for (const u of [patient, reachable, noPhone]) {
      expect(await Notification.exists({ user: u.user._id, kind: 'dose_missed' })).toBeTruthy();
    }
    const caretakerNote = await Notification.findOne({ user: noPhone.user._id });
    expect(caretakerNote.link).toBe(`/caretaking/patients/${patient.user.id}/dashboard`);
  });

  test('running low: in-app notice once when supply crosses the threshold', async () => {
    const { patient } = await patientWithMeds(['Metformin'], { supply: { quantityOnHand: 3, unitsPerDose: 1 }, refillThreshold: 2 });
    await processDueOccurrences(at('15:00'));
    await deliver();
    await handleInboundSms({ from: patient.phone, body: 'YES', now: at('15:05') });
    const note = await Notification.findOne({ user: patient.user._id, kind: 'refill_low' });
    expect(note.title).toBe('Running low on Metformin');
    expect(note.body).toMatch(/2 left/);
  });
});

describe('dashboard dose status', () => {
  test('each dose carries its reminder history, shared across the slot', async () => {
    // A slot two minutes ago in the patient's own time, so it's "today".
    const patient = await makeUser();
    const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Vancouver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .format(new Date(Date.now() - 2 * 60 * 1000));
    for (const name of ['Metformin', 'Vitamin D']) {
      const med = await Medication.create({
        patient: patient.user._id, owner: patient.user._id, source: 'patient', name, scheduleType: 'scheduled', schedule: { times: [hhmm] },
      });
      await generateForMedication(med, patient.user, new Date(Date.now() - 10 * 60 * 1000));
    }
    await processDueOccurrences(new Date());
    await deliver();
    const res = await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(patient.token));
    const doses = res.body.today;
    expect(doses).toHaveLength(2);
    // Both doses of the slot show the one shared reminder.
    for (const d of doses) {
      expect(d.state).toBe('reminded');
      expect(d.reminders).toEqual([expect.objectContaining({ tier: 'reminder_1', channel: 'sms', status: 'delivered' })]);
    }
    expect(res.body.limits.maxSnoozes).toBe(2);

    await request(app).post(`/api/patients/${patient.user.id}/doses/${doses[0].id}/snooze`).set(auth(patient.token)).expect(200);
    const after = await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(patient.token));
    expect(after.body.today.find((d) => d.id === doses[0].id)).toMatchObject({ state: 'snoozed', snoozeCount: 1 });
  });
});

describe('audit trail', () => {
  test('medication edits record what changed, by whom', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser();
    await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretaker.user._id, initiatedBy: 'patient', status: 'approved', accessLevel: 'edit' });
    const url = `/api/patients/${patient.user.id}/medications`;
    const { body } = await request(app).post(url).set(auth(patient.token)).send({ name: 'Metformin', strength: '500 mg', scheduleType: 'scheduled', schedule: { times: ['08:00'] } });
    await request(app).patch(`${url}/${body.medication.id}`).set(auth(caretaker.token)).send({ schedule: { times: ['09:30'] } }).expect(200);

    const events = await AuditEvent.find({ patient: patient.user._id, category: 'medications' }).sort({ at: 1 });
    expect(events.map((e) => e.action)).toEqual(['medication.added', 'medication.updated']);
    expect(events[1].summary).toBe('Changed Metformin 500 mg: times 8:00 AM → 9:30 AM');
    expect(events[1].actorRelation).toBe('caretaker');
    expect(events[1].actor.equals(caretaker.user._id)).toBe(true);
  });

  test('dose actions record the channel; system events have no actor', async () => {
    const { patient } = await patientWithMeds();
    await processDueOccurrences(at('15:00'));
    await deliver();
    await handleInboundSms({ from: patient.phone, body: 'yes', now: at('15:05') });
    const confirmed = await AuditEvent.findOne({ action: 'dose.confirmed' });
    expect(confirmed.summary).toMatch(/^Marked as taken: Metformin \(Oct 1, 8:00 AM dose\) by text reply$/);
    expect(confirmed.details.channel).toBe('sms');

    const { patient: p2 } = await patientWithMeds(['Aspirin'], {});
    p2.user.channels = p2.user.channels.filter((c) => c.kind !== 'phone');
    await p2.user.save();
    await processDueOccurrences(at('15:00'));
    const failed = await AuditEvent.findOne({ patient: p2.user._id, action: 'dose.delivery_failed' });
    expect(failed.actor).toBeNull();
    expect(failed.actorRelation).toBe('system');
    expect(await Notification.exists({ user: p2.user._id, kind: 'delivery_failed' })).toBeTruthy();
  });

  test('activity: patient sees changes, messages and who viewed; nobody else can read it', async () => {
    const { patient } = await patientWithMeds();
    const caretaker = await makeUser();
    await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretaker.user._id, initiatedBy: 'patient', status: 'approved' });
    await processDueOccurrences(at('15:00'));
    await deliver();
    await handleInboundSms({ from: patient.phone, body: 'yes', now: at('15:05') });
    await request(app).get(`/api/patients/${patient.user.id}/medications`).set(auth(caretaker.token)).expect(200);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(200);

    await request(app).get(`/api/patients/${patient.user.id}/activity`).set(auth(caretaker.token)).expect(403);

    const all = await request(app).get(`/api/patients/${patient.user.id}/activity`).set(auth(patient.token)).expect(200);
    const types = new Set(all.body.items.map((i) => i.type));
    expect(types).toEqual(new Set(['doses', 'messages', 'views']));
    const view = all.body.items.find((i) => i.type === 'views');
    expect(view).toMatchObject({ summary: `${caretaker.user.name} viewed your information`, view: { requests: 2 } });
    const msg = all.body.items.find((i) => i.type === 'messages');
    expect(msg).toMatchObject({ summary: 'Reminder text to you', message: { status: 'delivered', channel: 'sms' } });

    const onlyDoses = await request(app).get(`/api/patients/${patient.user.id}/activity?type=doses`).set(auth(patient.token));
    expect(onlyDoses.body.items.every((i) => i.type === 'doses')).toBe(true);
    // The patient's own views are never listed.
    expect(all.body.items.filter((i) => i.type === 'views')).toHaveLength(1);
  });
});
