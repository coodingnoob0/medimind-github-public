import request from 'supertest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/index.js';
import { startDb, stopDb, clearDb, auth, makeUser } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

const signupBody = (over = {}) => ({
  firstName: 'Pat',
  lastName: 'Patient',
  email: 'pat@example.test',
  phone: '604-555-0101',
  password: 'correct horse battery',
  timezone: 'America/Vancouver',
  accountType: 'patient',
  ...over,
});

function refreshCookie(res) {
  return res.headers['set-cookie'].find((c) => c.startsWith('mm_refresh=')).split(';')[0];
}

test('signup creates an unverified account that must verify email and phone', async () => {
  const res = await request(app).post('/api/auth/signup').send(signupBody());
  expect(res.status).toBe(201);
  const { accessToken, user } = res.body;
  expect(user.accountStatus).toBe('pending_verification');
  expect(user.channels.map((c) => c.value)).toEqual(['pat@example.test', '+16045550101']);

  // Unverified accounts can't reach patient data.
  const blocked = await request(app).get(`/api/patients/${user.id}/summary`).set(auth(accessToken));
  expect(blocked.status).toBe(403);

  for (const ch of user.channels) {
    await request(app).post(`/api/me/channels/${ch.id}/send-code`).set(auth(accessToken)).send({}).expect(200);
    const wrong = await request(app).post(`/api/me/channels/${ch.id}/check-code`).set(auth(accessToken)).send({ code: '000000' });
    expect(wrong.status).toBe(400);
    await request(app).post(`/api/me/channels/${ch.id}/check-code`).set(auth(accessToken)).send({ code: '123456' }).expect(200);
  }
  const me = await request(app).get('/api/me').set(auth(accessToken));
  expect(me.body.user.accountStatus).toBe('active');
  // Nobody picks a role at signup: a new account starts with nothing (Get started).
  expect(me.body.contexts).toEqual([]);
});

test('there is no way to self-register as a care provider', async () => {
  const res = await request(app).post('/api/auth/signup').send(signupBody({ accountType: 'provider' }));
  expect(res.status).toBe(400);
  expect(await User.countDocuments()).toBe(0);
});

test('duplicate email is rejected', async () => {
  await request(app).post('/api/auth/signup').send(signupBody()).expect(201);
  const res = await request(app).post('/api/auth/signup').send(signupBody({ phone: '604-555-0102' }));
  expect(res.status).toBe(409);
});

test('login, refresh rotation, and logout-everywhere', async () => {
  await request(app).post('/api/auth/signup').send(signupBody()).expect(201);
  const bad = await request(app).post('/api/auth/login').send({ email: 'pat@example.test', password: 'nope' });
  expect(bad.status).toBe(401);

  const login = await request(app).post('/api/auth/login').send({ email: 'PAT@example.test', password: 'correct horse battery' });
  expect(login.status).toBe(200);
  const cookie = refreshCookie(login);

  const refreshed = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
  expect(refreshed.status).toBe(200);
  expect(refreshed.body.accessToken).toBeTruthy();

  await request(app).post('/api/auth/logout-all').set(auth(login.body.accessToken)).expect(204);
  const after = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
  expect(after.status).toBe(401);
});

test('a phone verified on one account cannot be verified on another', async () => {
  const a = await request(app).post('/api/auth/signup').send(signupBody());
  const b = await request(app).post('/api/auth/signup').send(signupBody({ email: 'other@example.test' }));
  const phoneOf = (res) => res.body.user.channels.find((c) => c.kind === 'phone').id;
  await request(app).post(`/api/me/channels/${phoneOf(a)}/send-code`).set(auth(a.body.accessToken)).send({});
  await request(app).post(`/api/me/channels/${phoneOf(a)}/check-code`).set(auth(a.body.accessToken)).send({ code: '123456' }).expect(200);
  // Refused as soon as B asks for a code: no text goes to a number B can't use.
  const send = await request(app).post(`/api/me/channels/${phoneOf(b)}/send-code`).set(auth(b.body.accessToken)).send({});
  expect(send.status).toBe(409);
  const res = await request(app).post(`/api/me/channels/${phoneOf(b)}/check-code`).set(auth(b.body.accessToken)).send({ code: '123456' });
  expect(res.status).not.toBe(200);
});

describe('profile identity', () => {
  test('every account gets a unique, readable Profile ID that never changes', async () => {
    const res = await request(app).post('/api/auth/signup').send(signupBody());
    const { user } = res.body;
    expect(user.profileId).toMatch(/^MM-[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/);
    expect(user).toMatchObject({ firstName: 'Pat', lastName: 'Patient', name: 'Pat Patient', dateOfBirth: null });

    const ids = new Set([user.profileId]);
    for (let i = 0; i < 20; i += 1) ids.add((await makeUser()).user.profileId);
    expect(ids.size).toBe(21);

    const doc = await User.findById(user.id);
    doc.profileId = 'MM-2222-2222';
    await doc.save();
    expect((await User.findById(user.id)).profileId).toBe(user.profileId);
  });

  test('date of birth is optional and must be a real past date', async () => {
    const withDob = await request(app).post('/api/auth/signup').send(signupBody({ dateOfBirth: '1948-03-17' }));
    expect(withDob.body.user.dateOfBirth).toBe('1948-03-17');
    for (const bad of ['2999-01-01', '1948-02-30', '17/03/1948', '1850-01-01']) {
      const res = await request(app).post('/api/auth/signup').send(signupBody({ email: `x${bad.replace(/\W/g, '')}@example.test`, dateOfBirth: bad }));
      expect(res.status).toBe(400);
    }
  });

  test('names and date of birth can be edited; name is derived', async () => {
    const { token } = await makeUser();
    const res = await request(app)
      .patch('/api/me')
      .set(auth(token))
      .send({ firstName: 'Harman', lastName: 'Singh', dateOfBirth: '1990-05-01' });
    expect(res.body.user).toMatchObject({ firstName: 'Harman', lastName: 'Singh', name: 'Harman Singh', dateOfBirth: '1990-05-01' });
    const cleared = await request(app).patch('/api/me').set(auth(token)).send({ dateOfBirth: null });
    expect(cleared.body.user.dateOfBirth).toBeNull();
  });

  test('legacy accounts with only a name are backfilled', async () => {
    const { backfillProfiles } = await import('../src/services/seed.js');
    await User.collection.insertOne({ name: 'Legacy Person Two', email: 'legacy@example.test', timezone: 'America/Vancouver', channels: [] });
    await backfillProfiles();
    const legacy = await User.findOne({ email: 'legacy@example.test' });
    expect(legacy).toMatchObject({ firstName: 'Legacy', lastName: 'Person Two', name: 'Legacy Person Two' });
    expect(legacy.profileId).toMatch(/^MM-/);
  });
});

test('signup refuses a phone already verified on another account, before creating anything', async () => {
  await makeUser({}, { phone: '+16045550101' });
  const before = await User.countDocuments();
  const res = await request(app).post('/api/auth/signup').send(signupBody({ email: 'second@example.test' }));
  expect(res.status).toBe(409);
  expect(res.body.error).toMatch(/already used by another MediMind account/);
  expect(await User.countDocuments()).toBe(before);
});

test('an unverified account can switch to a different number; a taken one is refused before any code is sent', async () => {
  await makeUser({}, { phone: '+16045550199' });
  const { body } = await request(app).post('/api/auth/signup').send(signupBody()).expect(201);
  const token = body.accessToken;

  const taken = await request(app).post('/api/me/channels').set(auth(token)).send({ kind: 'phone', value: '604-555-0199' });
  expect(taken.status).toBe(409);

  const changed = await request(app).post('/api/me/channels').set(auth(token)).send({ kind: 'phone', value: '604-555-0150' }).expect(201);
  expect(changed.body.user.channels.filter((c) => c.kind === 'phone').map((c) => c.value)).toEqual(['+16045550150']);
  await request(app).post(`/api/me/channels/${changed.body.channelId}/send-code`).set(auth(token)).send({ via: 'sms' }).expect(200);
  await request(app).post(`/api/me/channels/${changed.body.channelId}/check-code`).set(auth(token)).send({ code: '123456' }).expect(200);
});

test('no code is sent to a number another account verified in the meantime', async () => {
  const { body } = await request(app).post('/api/auth/signup').send(signupBody()).expect(201);
  await makeUser({}, { phone: '+16045550101' });
  const phone = body.user.channels.find((c) => c.kind === 'phone');
  const res = await request(app).post(`/api/me/channels/${phone.id}/send-code`).set(auth(body.accessToken)).send({ via: 'sms' });
  expect(res.status).toBe(409);
  expect(res.body.error).toMatch(/already used by another MediMind account/);
});

test('reminder channel choices are saved and sent back, so Settings shows what was chosen', async () => {
  const { token } = await makeUser();
  const first = await request(app).patch('/api/me').set(auth(token)).send({ reminderPreferences: { first: 'voice' } }).expect(200);
  expect(first.body.user.reminderPreferences).toEqual({ first: 'voice', followUp: 'voice' });
  await request(app).patch('/api/me').set(auth(token)).send({ reminderPreferences: { followUp: 'sms' } }).expect(200);
  const me = await request(app).get('/api/me').set(auth(token)).expect(200);
  expect(me.body.user.reminderPreferences).toEqual({ first: 'voice', followUp: 'sms' });
});
