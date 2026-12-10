import request from 'supertest';
import { createApp } from '../src/app.js';
import { DoseOccurrence, Medication, PatientCaretakerLink, PatientProviderLink } from '../src/models/index.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

const medBody = { name: 'Metformin', strength: '500 mg', scheduleType: 'scheduled', schedule: { times: ['08:00', '20:00'] } };

async function world() {
  const patient = await makeUser();
  const caretakerEdit = await makeUser();
  const caretakerRead = await makeUser();
  const provider = await makeUser({ providerProfile: { practice: 'Clinic', accessRequest: '64b000000000000000000001' } });
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretakerEdit.user._id, initiatedBy: 'patient', status: 'approved', accessLevel: 'edit' });
  await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: caretakerRead.user._id, initiatedBy: 'patient', status: 'approved' });
  await PatientProviderLink.create({ patient: patient.user._id, provider: provider.user._id, status: 'approved' });
  return { patient, caretakerEdit, caretakerRead, provider, url: `/api/patients/${patient.user.id}/medications` };
}

test('patient adds a medication and occurrences are generated', async () => {
  const { patient, url } = await world();
  const res = await request(app).post(url).set(auth(patient.token)).send(medBody);
  expect(res.status).toBe(201);
  expect(res.body.medication.source).toBe('patient');
  expect(await DoseOccurrence.countDocuments({ medication: res.body.medication.id })).toBeGreaterThan(0);
});

test('PRN medications create no reminders', async () => {
  const { patient, url } = await world();
  const res = await request(app).post(url).set(auth(patient.token)).send({ name: 'Ventolin', scheduleType: 'prn', prnInstructions: 'shortness of breath' });
  expect(res.status).toBe(201);
  expect(await DoseOccurrence.countDocuments()).toBe(0);
});

test('edit-access caretakers can add medications; read-only caretakers cannot (FR-03)', async () => {
  const { caretakerEdit, caretakerRead, url } = await world();
  const res = await request(app).post(url).set(auth(caretakerEdit.token)).send(medBody).expect(201);
  // Added on the patient's behalf: patient-side source, caretaker recorded as owner.
  expect(res.body.medication.source).toBe('patient');
  expect(res.body.medication.owner).toBe(caretakerEdit.user.id);
  await request(app).post(url).set(auth(caretakerRead.token)).send(medBody).expect(403);
});

test('edit-access caretaker can change and discontinue a patient-added medication; read-only cannot', async () => {
  const { patient, caretakerEdit, caretakerRead, url } = await world();
  const { body } = await request(app).post(url).set(auth(patient.token)).send(medBody);
  const medUrl = `${url}/${body.medication.id}`;
  await request(app).patch(medUrl).set(auth(caretakerEdit.token)).send({ schedule: { times: ['09:00'] } }).expect(200);
  await request(app).patch(medUrl).set(auth(caretakerEdit.token)).send({ strength: '1000 mg', name: 'Metformin XR' }).expect(200);
  await request(app).patch(medUrl).set(auth(caretakerRead.token)).send({ schedule: { times: ['10:00'] } }).expect(403);
  await request(app).post(`${medUrl}/discontinue`).set(auth(caretakerRead.token)).expect(403);
  const med = await Medication.findById(body.medication.id);
  expect(med).toMatchObject({ name: 'Metformin XR', strength: '1000 mg' });
  expect(med.schedule.times).toEqual(['09:00']);
  await request(app).post(`${medUrl}/discontinue`).set(auth(caretakerEdit.token)).expect(200);
});

test('provider-prescribed medication: patient and edit caretaker can update extras only; providers have full edit', async () => {
  const { patient, caretakerEdit, provider, url } = await world();
  const { body } = await request(app).post(url).set(auth(provider.token)).send(medBody).expect(201);
  expect(body.medication.source).toBe('provider');
  const medUrl = `${url}/${body.medication.id}`;

  for (const who of [patient, caretakerEdit]) {
    await request(app).patch(medUrl).set(auth(who.token)).send({ strength: '1000 mg' }).expect(403);
    await request(app).patch(medUrl).set(auth(who.token)).send({ schedule: { times: ['09:00'] } }).expect(403);
    await request(app).post(`${medUrl}/discontinue`).set(auth(who.token)).expect(403);
    await request(app).patch(medUrl).set(auth(who.token)).send({ notes: 'take with food' }).expect(200);
  }

  await request(app).patch(medUrl).set(auth(provider.token)).send({ strength: '1000 mg' }).expect(200);
  const detail = await request(app).get(medUrl).set(auth(patient.token));
  expect(detail.body.editRules).toMatchObject({ groups: ['extras'], canDiscontinue: false });
  expect(detail.body.editRules.lockedReason).toMatch(/Prescribed by/);
});

test('a linked provider can edit any of the patient\'s medications, not only their own (FR-04)', async () => {
  const { patient, provider, url } = await world();
  const second = await makeUser({ providerProfile: { practice: 'Other clinic', accessRequest: '64b000000000000000000002' } });
  await PatientProviderLink.create({ patient: patient.user._id, provider: second.user._id, status: 'approved' });

  const own = await request(app).post(url).set(auth(patient.token)).send(medBody);
  await request(app).patch(`${url}/${own.body.medication.id}`).set(auth(provider.token)).send({ strength: '1 g' }).expect(200);

  const prescribed = await request(app).post(url).set(auth(provider.token)).send({ ...medBody, name: 'Ramipril' });
  await request(app).patch(`${url}/${prescribed.body.medication.id}`).set(auth(second.token)).send({ strength: '5 mg' }).expect(200);
  await request(app).post(`${url}/${prescribed.body.medication.id}/discontinue`).set(auth(second.token)).expect(200);
});

test('DIN from the matched drug record is stored and validated', async () => {
  const { patient, url } = await world();
  const ok = await request(app).post(url).set(auth(patient.token)).send({ ...medBody, din: '02162822', dpdDrugCode: '12345' });
  expect(ok.status).toBe(201);
  expect(ok.body.medication.din).toBe('02162822');
  await request(app).post(url).set(auth(patient.token)).send({ ...medBody, din: '123' }).expect(400);
});

test('after unlinking, provider-prescribed medications stay but the provider loses access', async () => {
  const { patient, provider, url } = await world();
  const { body } = await request(app).post(url).set(auth(provider.token)).send(medBody);
  const link = await PatientProviderLink.findOne({ provider: provider.user._id });
  await request(app).delete(`/api/patients/${patient.user.id}/providers/${link.id}`).set(auth(patient.token)).expect(204);
  await request(app).get(url).set(auth(provider.token)).expect(404);
  expect((await Medication.findById(body.medication.id)).status).toBe('active');
});

test('discontinuing removes future reminders', async () => {
  const { patient, url } = await world();
  const { body } = await request(app).post(url).set(auth(patient.token)).send(medBody);
  await request(app).post(`${url}/${body.medication.id}/discontinue`).set(auth(patient.token)).expect(200);
  expect(await DoseOccurrence.countDocuments({ medication: body.medication.id, state: 'scheduled' })).toBe(0);
});

// Wall-clock HH:MM in Vancouver, `minutesAgo` before now.
const vancouverTime = (minutesAgo) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Vancouver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(Date.now() - minutesAgo * 60 * 1000));

test('a time that passed a few minutes ago still gets today\'s dose; one hours ago starts tomorrow', async () => {
  const { patient, url } = await world();
  const recent = await request(app).post(url).set(auth(patient.token)).send({ ...medBody, schedule: { times: [vancouverTime(3)] } });
  const recentNext = await request(app).get(`${url}/${recent.body.medication.id}`).set(auth(patient.token));
  expect(new Date(recentNext.body.nextDose.scheduledTime).getTime()).toBeLessThan(Date.now());
  const summary = await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(patient.token));
  expect(summary.body.today.some((d) => d.medication.id === recent.body.medication.id)).toBe(true);

  const old = await request(app).post(url).set(auth(patient.token)).send({ ...medBody, schedule: { times: [vancouverTime(120)] } });
  const oldNext = await request(app).get(`${url}/${old.body.medication.id}`).set(auth(patient.token));
  expect(new Date(oldNext.body.nextDose.scheduledTime).getTime()).toBeGreaterThan(Date.now() + 20 * 3600 * 1000);
});
