import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import {
  AdminLog,
  AlertRule,
  AuditEvent,
  DoseOccurrence,
  Medication,
  Notification,
  PatientCaretakerLink,
  PatientProviderLink,
  SideEffectNote,
  User,
} from '../src/models/index.js';
import { env } from '../src/config/env.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

const admin = () => makeUser({ isAdmin: true, accountTypes: [] });
const provider = () => makeUser({ providerProfile: { practice: 'Harbour Clinic', accessRequest: '64b000000000000000000001' }, accountTypes: [] });

test('only admins reach the admin API', async () => {
  const someone = await makeUser();
  for (const path of ['/api/admin/overview', '/api/admin/accounts', '/api/admin/jobs', '/api/admin/log']) {
    await request(app).get(path).set(auth(someone.token)).expect(403);
  }
});

test('accounts list: identity and derived roles only, searchable and filterable', async () => {
  const a = await admin();
  const pat = await makeUser({ firstName: 'Pat', lastName: 'Searchable' });
  const care = await makeUser({ accountTypes: [] });
  await PatientCaretakerLink.create({ patient: pat.user._id, caretaker: care.user._id, initiatedBy: 'patient', status: 'approved' });
  await Medication.create({ patient: pat.user._id, owner: pat.user._id, source: 'patient', name: 'Secret med', scheduleType: 'prn' });
  await provider();

  const all = await request(app).get('/api/admin/accounts').set(auth(a.token)).expect(200);
  expect(all.body.total).toBe(4);
  const row = all.body.items.find((i) => i.email === pat.user.email);
  expect(row).toMatchObject({ roles: ['patient'], links: { caretakers: 1 }, phone: expect.stringMatching(/^\*\*\*-\*\*\*-\d{4}$/) });
  expect(JSON.stringify(all.body)).not.toMatch(/Secret med/);

  const providers = await request(app).get('/api/admin/accounts?role=provider').set(auth(a.token));
  expect(providers.body.items.map((i) => i.practice)).toEqual(['Harbour Clinic']);
  const caretakers = await request(app).get('/api/admin/accounts?role=caretaker').set(auth(a.token));
  expect(caretakers.body.items.map((i) => i.id)).toEqual([care.user.id]);
  const search = await request(app).get(`/api/admin/accounts?q=${pat.user.profileId}`).set(auth(a.token));
  expect(search.body.items.map((i) => i.id)).toEqual([pat.user.id]);
});

test('disable ends sessions and sign-in at once; enable restores the right status; both are logged', async () => {
  const a = await admin();
  const pat = await makeUser();
  await request(app).get('/api/me').set(auth(pat.token)).expect(200);

  await request(app).post(`/api/admin/accounts/${pat.user.id}/disable`).set(auth(a.token)).send({ reason: 'test' }).expect(200);
  await request(app).get('/api/me').set(auth(pat.token)).expect(401);
  expect((await User.findById(pat.user._id)).tokenVersion).toBe(1);

  await request(app).post(`/api/admin/accounts/${pat.user.id}/enable`).set(auth(a.token)).expect(200);
  expect((await User.findById(pat.user._id)).accountStatus).toBe('active');
  expect((await AdminLog.find().sort({ at: 1 })).map((l) => l.action)).toEqual(['account.disabled', 'account.enabled']);
});

test('admins cannot disable or delete themselves or other admins', async () => {
  const a = await admin();
  const b = await admin();
  await request(app).post(`/api/admin/accounts/${a.user.id}/disable`).set(auth(a.token)).send({}).expect(400);
  await request(app).post(`/api/admin/accounts/${b.user.id}/disable`).set(auth(a.token)).send({}).expect(403);
  await request(app).delete(`/api/admin/accounts/${b.user.id}`).set(auth(a.token)).send({ confirmEmail: b.user.email }).expect(403);
});

test('delete needs the email typed, removes the account and its data, keeps what it did on others\' records', async () => {
  const a = await admin();
  const doomed = await makeUser();
  const other = await makeUser();
  // doomed is a patient (with a caretaker) and also someone else's caretaker.
  await PatientCaretakerLink.create({ patient: doomed.user._id, caretaker: other.user._id, initiatedBy: 'patient', status: 'approved' });
  await PatientCaretakerLink.create({ patient: other.user._id, caretaker: doomed.user._id, initiatedBy: 'patient', status: 'approved', accessLevel: 'edit' });
  const med = await Medication.create({ patient: doomed.user._id, owner: doomed.user._id, source: 'patient', name: 'X', scheduleType: 'prn' });
  await DoseOccurrence.create({ occurrenceId: 'o1', slotKey: 's', patient: doomed.user._id, medication: med._id, localDate: '2026-10-01', localTime: '08:00', scheduledTime: new Date() });
  await Notification.create({ user: doomed.user._id, kind: 'refill_low', title: 't' });
  await AuditEvent.create({ patient: doomed.user._id, actor: doomed.user._id, actorRelation: 'self', category: 'doses', action: 'x', summary: 'mine' });
  const otherMed = await Medication.create({ patient: other.user._id, owner: other.user._id, source: 'patient', name: 'Y', scheduleType: 'prn' });
  await SideEffectNote.create({ patient: other.user._id, medication: otherMed._id, author: doomed.user._id, note: 'noted for other' });
  await AuditEvent.create({ patient: other.user._id, actor: doomed.user._id, actorRelation: 'caretaker', category: 'doses', action: 'x', summary: 'on other' });

  await request(app).delete(`/api/admin/accounts/${doomed.user.id}`).set(auth(a.token)).send({ confirmEmail: 'wrong@example.test' }).expect(400);
  const res = await request(app).delete(`/api/admin/accounts/${doomed.user.id}`).set(auth(a.token)).send({ confirmEmail: doomed.user.email.toUpperCase() }).expect(200);
  expect(res.body.removed).toMatchObject({ medications: 1, doses: 1, notifications: 1, caretakerLinks: 2, auditEvents: 1 });

  expect(await User.exists({ _id: doomed.user._id })).toBeNull();
  expect(await PatientCaretakerLink.countDocuments()).toBe(0);
  // The other patient's record keeps its history.
  expect(await SideEffectNote.countDocuments({ patient: other.user._id })).toBe(1);
  expect(await AuditEvent.countDocuments({ patient: other.user._id })).toBe(1);
  const entry = await AdminLog.findOne({ action: 'account.deleted' });
  expect(entry.target.email).toBe(doomed.user.email);
});

test('removing provider access keeps the account, ends patient links and alert rules', async () => {
  const a = await admin();
  const doc = await provider();
  const pat = await makeUser();
  await PatientProviderLink.create({ patient: pat.user._id, provider: doc.user._id, status: 'approved' });
  await AlertRule.create({ provider: doc.user._id, condition: { type: 'missed_count_in_days', count: 3, days: 7 }, channels: ['in_app'] });

  await request(app).post(`/api/admin/accounts/${doc.user.id}/revoke-provider`).set(auth(a.token)).expect(200);
  const after = await User.findById(doc.user._id);
  expect(after.isProvider).toBe(false);
  expect((await PatientProviderLink.findOne()).status).toBe('revoked');
  expect((await AlertRule.findOne()).active).toBe(false);
  await request(app).get(`/api/patients/${pat.user.id}/summary`).set(auth(doc.token)).expect(404);
  await request(app).post(`/api/admin/accounts/${doc.user.id}/revoke-provider`).set(auth(a.token)).expect(409);
});

test('jobs view lists every job with health; run-now needs the scheduler running', async () => {
  const a = await admin();
  await mongoose.connection.db.collection('agendaJobs').insertOne({
    name: 'send-messages', repeatInterval: '15 seconds', lastRunAt: new Date(), lastFinishedAt: new Date(),
    nextRunAt: new Date(Date.now() + 15000), failCount: 2, failReason: 'boom', failedAt: new Date(Date.now() + 1000),
  });
  const res = await request(app).get('/api/admin/jobs').set(auth(a.token)).expect(200);
  expect(res.body.running).toBe(false);
  const send = res.body.jobs.find((j) => j.name === 'send-messages');
  expect(send).toMatchObject({ health: 'failing', failReason: 'boom' });
  expect(res.body.jobs.find((j) => j.name === 'process-doses').health).toBe('not_scheduled');
  await request(app).post('/api/admin/jobs/process-doses/run').set(auth(a.token)).expect(409);
  await mongoose.connection.db.collection('agendaJobs').deleteMany({});
});

describe('more admins', () => {
  afterEach(() => {
    env.admin.email = '';
  });

  test('any admin adds an admin with just an email and password; it works straight away, email unverified', async () => {
    const admin = await makeUser({ isAdmin: true }, { phone: false });
    const res = await request(app)
      .post('/api/admin/admins')
      .set(auth(admin.token))
      .send({ firstName: 'Second', lastName: 'Admin', email: 'Second.Admin@medimind.test', password: 'a long password 1' })
      .expect(201);
    expect(res.body.email).toBe('second.admin@medimind.test');
    const login = await request(app).post('/api/auth/login').send({ email: 'second.admin@medimind.test', password: 'a long password 1' }).expect(200);
    expect(login.body.user).toMatchObject({ isAdmin: true, accountStatus: 'active' });
    expect(login.body.user.channels).toEqual([expect.objectContaining({ kind: 'email', verificationStatus: 'unverified' })]);
    expect(await AdminLog.exists({ action: 'admin.created', 'target.email': 'second.admin@medimind.test' })).toBeTruthy();

    await request(app)
      .post('/api/admin/admins')
      .set(auth(admin.token))
      .send({ firstName: 'Again', lastName: 'Admin', email: 'second.admin@medimind.test', password: 'a long password 1' })
      .expect(409);
    const patient = await makeUser();
    await request(app).post('/api/admin/admins').set(auth(patient.token)).send({ firstName: 'X', lastName: 'Y', email: 'x@y.test', password: 'a long password 1' }).expect(403);
  });

  test('only the main admin (ADMIN_EMAIL) can change other admins; nobody changes themselves', async () => {
    const main = await makeUser({ isAdmin: true, email: 'owner@medimind.test' }, { phone: false });
    const other = await makeUser({ isAdmin: true }, { phone: false });
    const third = await makeUser({ isAdmin: true }, { phone: false });
    env.admin.email = 'owner@medimind.test';

    await request(app).post(`/api/admin/accounts/${third.user.id}/disable`).set(auth(other.token)).send({}).expect(403);
    await request(app).post(`/api/admin/accounts/${main.user.id}/disable`).set(auth(other.token)).send({}).expect(403);
    await request(app).post(`/api/admin/accounts/${main.user.id}/disable`).set(auth(main.token)).send({}).expect(400);
    await request(app).post(`/api/admin/accounts/${third.user.id}/disable`).set(auth(main.token)).send({}).expect(200);

    const list = await request(app).get('/api/admin/accounts').query({ role: 'admin' }).set(auth(other.token)).expect(200);
    const byId = Object.fromEntries(list.body.items.map((a) => [a.id, a]));
    expect(byId[main.user.id]).toMatchObject({ manageable: false, mainAdmin: true });
    expect(byId[third.user.id].manageable).toBe(false);
  });
});
