import request from 'supertest';
import { createApp } from '../src/app.js';
import { MessageLog, Notification, PatientCaretakerLink, PatientProviderLink, User } from '../src/models/index.js';
import { sentMailForTests } from '../src/services/mailer.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => {
  await clearDb();
  sentMailForTests.length = 0;
});

async function approvedLink(patient, caretaker, extra = {}) {
  return PatientCaretakerLink.create({
    patient: patient._id,
    caretaker: caretaker._id,
    initiatedBy: 'patient',
    status: 'approved',
    ...extra,
  });
}

describe('patient-initiated caretaker invite', () => {
  test('existing caretaker accepts; default access is read-only, non-primary', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser({ accountTypes: ['caretaker'] });

    await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers`)
      .set(auth(patient.token))
      .send({ contact: caretaker.user.email })
      .expect(201);

    // Pending: no access yet.
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(404);

    const reqs = await request(app).get('/api/caretaking/requests').set(auth(caretaker.token));
    expect(reqs.body.incoming).toHaveLength(1);
    await request(app)
      .post(`/api/caretaking/requests/${reqs.body.incoming[0].id}/respond`)
      .set(auth(caretaker.token))
      .send({ approve: true })
      .expect(200);

    const link = await PatientCaretakerLink.findOne({ patient: patient.user._id });
    expect(link.status).toBe('approved');
    expect(link.accessLevel).toBe('read_only');
    expect(link.isPrimary).toBe(false);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(200);
  });

  test('invite accepted by the account holding the invited contact is approved immediately', async () => {
    const patient = await makeUser();
    await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers`)
      .set(auth(patient.token))
      .send({ contact: 'newperson@example.test' })
      .expect(201);
    const mail = sentMailForTests.find((m) => m.to === 'newperson@example.test');
    const token = mail.text.match(/invite\/caretaker\/([\w-]+)/)[1];

    const info = await request(app).get(`/api/invites/caretaker/${token}`);
    expect(info.body.inviterName).toBe(patient.user.name);

    const invitee = await makeUser({ email: 'newperson@example.test', accountTypes: ['caretaker'] });
    const res = await request(app).post(`/api/invites/caretaker/${token}/accept`).set(auth(invitee.token)).expect(200);
    expect(res.body).toMatchObject({ status: 'approved', awaitingConfirmation: false });
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(invitee.token)).expect(200);
  });

  test('invite accepted from a different account waits for the patient to confirm; nobody verifies a number that is not theirs', async () => {
    const patient = await makeUser();
    await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers`)
      .set(auth(patient.token))
      .send({ contact: '604-555-0144' })
      .expect(201);
    const sms = await MessageLog.findOne({ kind: 'invite', to: '+16045550144' });
    const token = sms.body.match(/invite\/caretaker\/([\w-]+)/)[1];

    // Signed up with a different phone number.
    const caretaker = await makeUser({ accountTypes: ['caretaker'] });
    const res = await request(app).post(`/api/invites/caretaker/${token}/accept`).set(auth(caretaker.token)).expect(200);
    expect(res.body).toMatchObject({ status: 'pending', awaitingConfirmation: true });
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(404);
    // The token can't be used again by someone else.
    await request(app).post(`/api/invites/caretaker/${token}/accept`).set(auth((await makeUser()).token)).expect(404);

    const mgmt = await request(app).get(`/api/patients/${patient.user.id}/caretakers`).set(auth(patient.token));
    const pending = mgmt.body.incoming[0];
    expect(pending).toMatchObject({ confirmInvite: true, name: caretaker.user.name, profileId: caretaker.user.profileId, sentTo: '***-***-0144' });
    expect(await Notification.exists({ user: patient.user._id, kind: 'link_confirm' })).toBeTruthy();
    // The caretaker can't confirm on the patient's behalf.
    await request(app).post(`/api/caretaking/requests/${pending.id}/respond`).set(auth(caretaker.token)).send({ approve: true }).expect(404);

    await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers/${pending.id}/respond`)
      .set(auth(patient.token))
      .send({ approve: true })
      .expect(200);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(200);
    expect(await Notification.exists({ user: caretaker.user._id, kind: 'link_accepted' })).toBeTruthy();
  });

  test('invite by Profile ID goes straight to that account', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser({ accountTypes: ['caretaker'] });
    await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers`)
      .set(auth(patient.token))
      .send({ contact: caretaker.user.profileId.toLowerCase().replace(/-/g, '') })
      .expect(201);
    expect(await Notification.exists({ user: caretaker.user._id, kind: 'link_request' })).toBeTruthy();
    const reqs = await request(app).get('/api/caretaking/requests').set(auth(caretaker.token));
    expect(reqs.body.incoming[0]).toMatchObject({ patientName: patient.user.name, profileId: patient.user.profileId });

    const unknown = await request(app).post(`/api/patients/${patient.user.id}/caretakers`).set(auth(patient.token)).send({ contact: 'MM-2222-2222' });
    expect(unknown.status).toBe(404);
  });
});

describe('caretaker-initiated request', () => {
  test('grants nothing until the patient approves; response does not reveal whether the contact exists', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser({ accountTypes: ['caretaker'] });

    const real = await request(app).post('/api/caretaking/requests').set(auth(caretaker.token)).send({ contact: patient.phone });
    const fake = await request(app).post('/api/caretaking/requests').set(auth(caretaker.token)).send({ contact: 'nobody@example.test' });
    const fakeProfile = await request(app).post('/api/caretaking/requests').set(auth(caretaker.token)).send({ contact: 'MM-2222-2222' });
    expect(fakeProfile.status).toBe(201);
    expect(fakeProfile.body).toEqual(real.body);
    expect(real.status).toBe(201);
    expect(fake.status).toBe(201);
    expect(real.body).toEqual(fake.body);

    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(404);

    const mgmt = await request(app).get(`/api/patients/${patient.user.id}/caretakers`).set(auth(patient.token));
    expect(mgmt.body.incoming).toHaveLength(1);
    // The caretaker can't approve their own request.
    await request(app)
      .post(`/api/caretaking/requests/${mgmt.body.incoming[0].id}/respond`)
      .set(auth(caretaker.token))
      .send({ approve: true })
      .expect(404);

    await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers/${mgmt.body.incoming[0].id}/respond`)
      .set(auth(patient.token))
      .send({ approve: true })
      .expect(200);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(caretaker.token)).expect(200);
  });

  test('a request to a contact that later signs up is claimed on verification', async () => {
    const caretaker = await makeUser({ accountTypes: ['caretaker'] });
    await request(app).post('/api/caretaking/requests').set(auth(caretaker.token)).send({ contact: 'late@example.test' }).expect(201);

    const signup = await request(app).post('/api/auth/signup').send({
      firstName: 'Late', lastName: 'Patient', email: 'late@example.test', phone: '604-555-0199',
      password: 'correct horse battery', timezone: 'America/Toronto', accountType: 'patient',
    });
    const { accessToken, user } = signup.body;
    const email = user.channels.find((c) => c.kind === 'email');
    await request(app).post(`/api/me/channels/${email.id}/send-code`).set(auth(accessToken)).send({});
    await request(app).post(`/api/me/channels/${email.id}/check-code`).set(auth(accessToken)).send({ code: '123456' }).expect(200);

    const link = await PatientCaretakerLink.findOne({ caretaker: caretaker.user._id });
    expect(link.patient.toString()).toBe(user.id);
    expect(link.status).toBe('pending');
  });
});

describe('caps', () => {
  test('maximum of 3 caretakers', async () => {
    const patient = await makeUser();
    for (let i = 0; i < 3; i += 1) await approvedLink(patient.user, (await makeUser()).user);
    const res = await request(app)
      .post(`/api/patients/${patient.user.id}/caretakers`)
      .set(auth(patient.token))
      .send({ contact: 'fourth@example.test' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Maximum of 3/);
  });

  test('maximum of 2 primary caretakers', async () => {
    const patient = await makeUser();
    const links = [];
    for (let i = 0; i < 3; i += 1) links.push(await approvedLink(patient.user, (await makeUser()).user));
    const set = (link) =>
      request(app).patch(`/api/patients/${patient.user.id}/caretakers/${link.id}`).set(auth(patient.token)).send({ isPrimary: true });
    await set(links[0]).expect(200);
    await set(links[1]).expect(200);
    const third = await set(links[2]);
    expect(third.status).toBe(409);
    expect(await PatientCaretakerLink.countDocuments({ isPrimary: true })).toBe(2);
  });

  test('concurrent approvals cannot exceed the cap', async () => {
    const patient = await makeUser();
    for (let i = 0; i < 2; i += 1) await approvedLink(patient.user, (await makeUser()).user);
    const pending = [];
    for (let i = 0; i < 3; i += 1) {
      pending.push(
        await PatientCaretakerLink.create({ patient: patient.user._id, caretaker: (await makeUser()).user._id, initiatedBy: 'caretaker' }),
      );
    }
    await Promise.all(
      pending.map((l) =>
        request(app).post(`/api/patients/${patient.user.id}/caretakers/${l.id}/respond`).set(auth(patient.token)).send({ approve: true }),
      ),
    );
    expect(await PatientCaretakerLink.countDocuments({ patient: patient.user._id, status: 'approved' })).toBe(3);
  });

  test('only the patient can change access level or primary flag', async () => {
    const patient = await makeUser();
    const caretaker = await makeUser();
    const link = await approvedLink(patient.user, caretaker.user);
    await request(app)
      .patch(`/api/patients/${patient.user.id}/caretakers/${link.id}`)
      .set(auth(caretaker.token))
      .send({ accessLevel: 'edit' })
      .expect(403);
  });
});

describe('care provider access requests', () => {
  test('submitting creates no account; approval creates one with a setup link', async () => {
    const res = await request(app).post('/api/provider-requests').send({
      firstName: 'Jane', lastName: 'Doe', email: 'doe@clinic.test', practice: 'Clinic', professionalId: 'CPSBC 1234',
    });
    expect(res.status).toBe(201);
    expect(await User.countDocuments({ email: 'doe@clinic.test' })).toBe(0);

    const status = await request(app).get(`/api/provider-requests/status/${res.body.statusToken}`);
    expect(status.body.status).toBe('pending');

    const nonAdmin = await makeUser();
    await request(app).get('/api/provider-requests').set(auth(nonAdmin.token)).expect(403);

    const admin = await makeUser({ isAdmin: true });
    const list = await request(app).get('/api/provider-requests').set(auth(admin.token));
    expect(list.body.requests).toHaveLength(1);
    await request(app).post(`/api/provider-requests/${list.body.requests[0].id}/approve`).set(auth(admin.token)).expect(200);

    const provider = await User.findOne({ email: 'doe@clinic.test' });
    expect(provider.isProvider).toBe(true);
    expect(provider.accountStatus).toBe('pending_verification');

    const mail = sentMailForTests.find((m) => /approved/.test(m.subject));
    const token = mail.text.match(/provider-setup\/([\w-]+)/)[1];
    const setup = await request(app)
      .post(`/api/auth/provider-setup/${token}`)
      .send({ password: 'a strong password', phone: '604-555-0177', timezone: 'America/Edmonton' });
    expect(setup.status).toBe(200);
    // Link is single-use.
    await request(app).get(`/api/auth/provider-setup/${token}`).expect(404);
  });

  test('rejection creates no account and exposes the reason on the status page', async () => {
    const res = await request(app).post('/api/provider-requests').send({ firstName: 'X', lastName: 'Y', email: 'x@clinic.test', practice: 'P' });
    const admin = await makeUser({ isAdmin: true });
    const list = await request(app).get('/api/provider-requests').set(auth(admin.token));
    await request(app)
      .post(`/api/provider-requests/${list.body.requests[0].id}/reject`)
      .set(auth(admin.token))
      .send({ reason: 'Could not verify practice' })
      .expect(200);
    expect(await User.countDocuments({ email: 'x@clinic.test' })).toBe(0);
    const status = await request(app).get(`/api/provider-requests/status/${res.body.statusToken}`);
    expect(status.body).toMatchObject({ status: 'rejected', rejectionReason: 'Could not verify practice' });
  });

  test('provider-initiated patient link needs patient approval', async () => {
    const provider = await makeUser({ providerProfile: { practice: 'Clinic', accessRequest: '64b000000000000000000001' } });
    const patient = await makeUser();
    await request(app).post('/api/provider/invites').set(auth(provider.token)).send({ contact: patient.user.email }).expect(201);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(provider.token)).expect(404);

    const pending = await request(app).get(`/api/patients/${patient.user.id}/providers`).set(auth(patient.token));
    await request(app)
      .post(`/api/patients/${patient.user.id}/providers/${pending.body.incoming[0].id}/respond`)
      .set(auth(patient.token))
      .send({ approve: true })
      .expect(200);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(provider.token)).expect(200);
    const list = await request(app).get('/api/provider/patients').set(auth(provider.token));
    expect(list.body.patients).toHaveLength(1);
  });

  test('provider invite accepted from a different account needs the provider to confirm', async () => {
    const provider = await makeUser({ providerProfile: { practice: 'Clinic', accessRequest: '64b000000000000000000001' } });
    await request(app).post('/api/provider/invites').set(auth(provider.token)).send({ contact: 'someone-else@example.test' }).expect(201);
    const token = sentMailForTests.find((m) => m.to === 'someone-else@example.test').text.match(/invite\/provider\/([\w-]+)/)[1];

    const patient = await makeUser();
    const res = await request(app).post(`/api/invites/provider/${token}/accept`).set(auth(patient.token)).expect(200);
    expect(res.body.awaitingConfirmation).toBe(true);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(provider.token)).expect(404);

    const invites = await request(app).get('/api/provider/invites').set(auth(provider.token));
    expect(invites.body.invites[0].confirm).toMatchObject({ name: patient.user.name, profileId: patient.user.profileId });
    await request(app).post(`/api/provider/invites/${invites.body.invites[0].id}/respond`).set(auth(provider.token)).send({ approve: true }).expect(200);
    await request(app).get(`/api/patients/${patient.user.id}/summary`).set(auth(provider.token)).expect(200);
    expect((await PatientProviderLink.findOne({ provider: provider.user._id })).status).toBe('approved');
  });
});
