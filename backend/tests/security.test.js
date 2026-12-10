import request from 'supertest';
import twilio from 'twilio';
import { createApp } from '../src/app.js';
import { PatientCaretakerLink, Medication, AccessLog, WebhookEvent } from '../src/models/index.js';
import { startDb, stopDb, clearDb, makeUser } from './setup.js';

const app = createApp();

beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

async function seedMedication(patient) {
  return Medication.create({
    patient: patient._id,
    owner: patient._id,
    source: 'patient',
    name: 'Metformin',
    strength: '500 mg',
    scheduleType: 'scheduled',
    schedule: { times: ['08:00'] },
  });
}

describe('IDOR', () => {
  test('a patient cannot read another patient\'s medications', async () => {
    const alice = await makeUser();
    const bob = await makeUser();
    await seedMedication(bob.user);

    const res = await request(app)
      .get(`/api/patients/${bob.user.id}/medications`)
      .set('Authorization', `Bearer ${alice.token}`);

    expect(res.status).toBe(404);
    expect(res.body.medications).toBeUndefined();
  });

  test('a patient can read their own medications, and the read is logged', async () => {
    const alice = await makeUser();
    await seedMedication(alice.user);

    const res = await request(app)
      .get(`/api/patients/${alice.user.id}/medications`)
      .set('Authorization', `Bearer ${alice.token}`);

    expect(res.status).toBe(200);
    expect(res.body.medications).toHaveLength(1);
    expect(await AccessLog.countDocuments({ actor: alice.user._id, relation: 'self' })).toBe(1);
  });

  test('requests without a token are rejected', async () => {
    const alice = await makeUser();
    const res = await request(app).get(`/api/patients/${alice.user.id}/medications`);
    expect(res.status).toBe(401);
  });
});

describe('caretaker access', () => {
  test('pending link grants nothing', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser();
    await PatientCaretakerLink.create({
      patient: patient.user._id,
      caretaker: caretaker.user._id,
      initiatedBy: 'caretaker',
    });

    const res = await request(app)
      .get(`/api/patients/${patient.user.id}/medications`)
      .set('Authorization', `Bearer ${caretaker.token}`);
    expect(res.status).toBe(404);
  });

  test('read-only caretaker cannot add medications', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser();
    await PatientCaretakerLink.create({
      patient: patient.user._id,
      caretaker: caretaker.user._id,
      initiatedBy: 'patient',
      status: 'approved',
      accessLevel: 'read_only',
    });

    const res = await request(app)
      .post(`/api/patients/${patient.user.id}/medications`)
      .set('Authorization', `Bearer ${caretaker.token}`)
      .send({ name: 'Anything' });
    expect(res.status).toBe(403);
  });

  test('revocation takes effect on the very next request with the same token', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser();
    const link = await PatientCaretakerLink.create({
      patient: patient.user._id,
      caretaker: caretaker.user._id,
      initiatedBy: 'patient',
      status: 'approved',
    });
    const url = `/api/patients/${patient.user.id}/medications`;

    const before = await request(app).get(url).set('Authorization', `Bearer ${caretaker.token}`);
    expect(before.status).toBe(200);

    link.status = 'revoked';
    link.revokedAt = new Date();
    await link.save();

    const after = await request(app).get(url).set('Authorization', `Bearer ${caretaker.token}`);
    expect(after.status).toBe(404);
  });
});

describe('Twilio webhooks', () => {
  test('rejects a POST without a valid signature', async () => {
    const res = await request(app)
      .post('/api/webhooks/twilio/sms/inbound')
      .type('form')
      .send({ From: '+16045550000', Body: 'YES', MessageSid: 'SMfake' });
    expect(res.status).toBe(403);
  });

  test('rejects a POST with a forged signature', async () => {
    const res = await request(app)
      .post('/api/webhooks/twilio/sms/status')
      .set('X-Twilio-Signature', 'forged')
      .type('form')
      .send({ MessageSid: 'SMfake', MessageStatus: 'delivered' });
    expect(res.status).toBe(403);
  });

  test('accepts a correctly signed request and ignores a redelivery', async () => {
    const patient = await makeUser();
    const params = { From: patient.phone, Body: 'hello', MessageSid: 'SMreal123' };
    const url = 'http://localhost:4000/api/webhooks/twilio/sms/inbound';
    const signature = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN, url, params);

    const first = await request(app)
      .post('/api/webhooks/twilio/sms/inbound')
      .set('X-Twilio-Signature', signature)
      .type('form')
      .send(params);
    expect(first.status).toBe(200);
    expect(first.text).toMatch(/<Message>/);

    const again = await request(app)
      .post('/api/webhooks/twilio/sms/inbound')
      .set('X-Twilio-Signature', signature)
      .type('form')
      .send(params);
    expect(again.status).toBe(200);
    expect(again.text).not.toMatch(/<Message>/);
    expect(await WebhookEvent.countDocuments({ sid: 'SMreal123' })).toBe(1);
  });
});

describe('dev tools', () => {
  test('are admin-only: patients cannot read the outbox or reply as another phone', async () => {
    const patient = await makeUser();
    const victim = await makeUser();
    await request(app).get('/api/dev/outbox').set('Authorization', `Bearer ${patient.token}`).expect(403);
    await request(app).post('/api/dev/sms').set('Authorization', `Bearer ${patient.token}`).send({ from: victim.phone, body: 'YES' }).expect(403);
    const admin = await makeUser({ isAdmin: true });
    await request(app).get('/api/dev/outbox').set('Authorization', `Bearer ${admin.token}`).expect(200);
  });
});
