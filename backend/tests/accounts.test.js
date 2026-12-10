import request from 'supertest';
import { createApp } from '../src/app.js';
import { AuditEvent, DoseOccurrence, Medication, PatientCaretakerLink, User } from '../src/models/index.js';
import { deliverableChannels } from '../src/utils/channels.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

const phones = (u) => u.channels.filter((c) => c.kind === 'phone');
const code = { code: '123456' };

describe('one phone number per account (care providers excepted)', () => {
  test('a new number is a pending change; verifying it replaces the old one and keeps its settings', async () => {
    const { user, token, phone } = await makeUser({}, { voice: true });
    const add = await request(app).post('/api/me/channels').set(auth(token)).send({ kind: 'phone', value: '604-555-7777' }).expect(201);

    let fresh = await User.findById(user._id);
    expect(phones(fresh).map((c) => [c.value, c.verificationStatus])).toEqual([[phone, 'verified'], ['+16045557777', 'unverified']]);
    // Until verified, reminders still go to the old number only.
    expect(deliverableChannels(fresh, 'reminder').map((c) => c.value)).toEqual([phone]);

    // Typing a different new number replaces the pending one, not the current one.
    const again = await request(app).post('/api/me/channels').set(auth(token)).send({ kind: 'phone', value: '604-555-8888' }).expect(201);
    fresh = await User.findById(user._id);
    expect(phones(fresh).map((c) => c.value)).toEqual([phone, '+16045558888']);
    expect(add.body.channelId).not.toBe(again.body.channelId);

    await request(app).post(`/api/me/channels/${again.body.channelId}/send-code`).set(auth(token)).send({}).expect(200);
    await request(app).post(`/api/me/channels/${again.body.channelId}/check-code`).set(auth(token)).send(code).expect(200);
    fresh = await User.findById(user._id);
    expect(phones(fresh)).toHaveLength(1);
    expect(phones(fresh)[0]).toMatchObject({ value: '+16045558888', verificationStatus: 'verified', useForEscalationVoice: true });
    expect((await AuditEvent.findOne({ action: 'contact.phone_changed' })).summary).toBe(`Changed phone number from ${phone} to +16045558888`);
  });

  test('the only verified phone cannot be removed; a pending change can be cancelled', async () => {
    const { user, token } = await makeUser();
    const only = phones(user)[0];
    const res = await request(app).delete(`/api/me/channels/${only.id}`).set(auth(token));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/need a verified phone/);

    const pending = await request(app).post('/api/me/channels').set(auth(token)).send({ kind: 'phone', value: '604-555-7777' });
    await request(app).delete(`/api/me/channels/${pending.body.channelId}`).set(auth(token)).expect(200);
    expect(phones(await User.findById(user._id))).toHaveLength(1);
  });

  test('a care provider can keep several verified phones', async () => {
    const { user, token } = await makeUser({ providerProfile: { practice: 'Clinic', accessRequest: '64b000000000000000000001' } });
    const add = await request(app).post('/api/me/channels').set(auth(token)).send({ kind: 'phone', value: '604-555-7777' }).expect(201);
    await request(app).post(`/api/me/channels/${add.body.channelId}/send-code`).set(auth(token)).send({}).expect(200);
    await request(app).post(`/api/me/channels/${add.body.channelId}/check-code`).set(auth(token)).send(code).expect(200);
    expect(phones(await User.findById(user._id)).filter((c) => c.verificationStatus === 'verified')).toHaveLength(2);
  });

  test("an edit-access caretaker changing the patient's number follows the same rule", async () => {
    const patient = await makeUser();
    const caretaker = await makeUser();
    await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretaker.user._id, initiatedBy: 'patient', status: 'approved', accessLevel: 'edit' });
    const base = `/api/patients/${patient.user.id}/channels`;
    const add = await request(app).post(base).set(auth(caretaker.token)).send({ kind: 'phone', value: '604-555-7777' }).expect(201);
    await request(app).post(`${base}/${add.body.channelId}/send-code`).set(auth(caretaker.token)).send({}).expect(200);
    await request(app).post(`${base}/${add.body.channelId}/check-code`).set(auth(caretaker.token)).send(code).expect(200);
    expect(phones(await User.findById(patient.user._id)).map((c) => c.value)).toEqual(['+16045557777']);
  });
});

describe('roles come from what the account has, not the signup type', () => {
  test('someone who signed up as a caretaker but has their own medication and caretaker is a patient too', async () => {
    const alice = await makeUser({ accountTypes: ['patient'] });
    const bob = await makeUser({ accountTypes: ['caretaker'] });
    // Mutual caretakers.
    await PatientCaretakerLink.create({ patient: alice.user._id, caretaker: bob.user._id, initiatedBy: 'patient', status: 'approved' });
    await PatientCaretakerLink.create({ patient: bob.user._id, caretaker: alice.user._id, initiatedBy: 'caretaker', status: 'approved' });

    const types = async (u) => (await request(app).get('/api/me').set(auth(u.token))).body.contexts.map((c) => c.type);
    expect(await types(bob)).toEqual(['patient', 'caretaker']);
    expect(await types(alice)).toEqual(['patient', 'caretaker']);

    // A caretaker-only account with nothing of its own stays caretaker-only.
    const carol = await makeUser({ accountTypes: ['caretaker'] });
    expect(await types(carol)).toEqual(['caretaker']);
    // ...until they add a medication of their own.
    await Medication.create({ patient: carol.user._id, owner: carol.user._id, source: 'patient', name: 'Vitamin D', scheduleType: 'prn' });
    expect(await types(carol)).toEqual(['patient', 'caretaker']);
  });

  test('people you care for are flagged when a missed-dose alert is waiting', async () => {
    const alice = await makeUser();
    const bob = await makeUser({ accountTypes: ['caretaker'] });
    await PatientCaretakerLink.create({ patient: alice.user._id, caretaker: bob.user._id, initiatedBy: 'patient', status: 'approved' });
    const med = await Medication.create({ patient: alice.user._id, owner: alice.user._id, source: 'patient', name: 'X', scheduleType: 'prn' });
    const careFor = async () => (await request(app).get('/api/me').set(auth(bob.token))).body.contexts.find((c) => c.type === 'caretaker').patients;

    expect(await careFor()).toEqual([{ id: alice.user.id, name: alice.user.name, needsAttention: false }]);
    await DoseOccurrence.create({
      occurrenceId: 'x', slotKey: 'x', patient: alice.user._id, medication: med._id, localDate: '2026-10-01', localTime: '08:00',
      scheduledTime: new Date(), state: 'missed', escalation: { status: 'active' },
    });
    expect((await careFor())[0].needsAttention).toBe(true);
  });

  test('a new account has no roles until it does something; pending requests and Get started choices count', async () => {
    const types = async (u) => (await request(app).get('/api/me').set(auth(u.token))).body.contexts.map((c) => c.type);
    const fresh = () => makeUser({ accountTypes: [] });

    expect(await types(await fresh())).toEqual([]);

    // Asked someone to let them be their caretaker (still pending).
    const asker = await fresh();
    await PatientCaretakerLink.create({ patient: null, caretaker: asker.user._id, initiatedBy: 'caretaker', inviteContact: { kind: 'email', value: 'x@example.test' } });
    expect(await types(asker)).toEqual(['caretaker']);

    // Someone asked to be their caretaker (pending): they need My health to approve it.
    const asked = await fresh();
    await PatientCaretakerLink.create({ patient: asked.user._id, caretaker: asker.user._id, initiatedBy: 'caretaker' });
    expect(await types(asked)).toEqual(['patient']);

    // Get started: "Track my medications".
    const tracker = await fresh();
    await request(app).patch('/api/me').set(auth(tracker.token)).send({ accountTypes: ['patient'] }).expect(200);
    expect(await types(tracker)).toEqual(['patient']);
  });
});
