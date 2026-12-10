import request from 'supertest';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app.js';
import { AdminLog, User } from '../src/models/index.js';
import { base32Decode, base32Encode, stepAt, totpAt } from '../src/utils/totp.js';
import { sentMailForTests } from '../src/services/mailer.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

// Two-step login: optional, by authenticator app, text or email, with
// single-use recovery codes. Codes in tests: 123456 for text and email.

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => {
  sentMailForTests.length = 0;
  await clearDb();
});

const PASSWORD = 'a long password 1';
async function person(overrides = {}) {
  const made = await makeUser(overrides);
  made.user.passwordHash = await bcrypt.hash(PASSWORD, 4);
  await made.user.save();
  return made;
}
const login = (email, password = PASSWORD) => request(app).post('/api/auth/login').send({ email, password });

describe('TOTP', () => {
  test('matches the RFC 6238 test values', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpAt(secret, stepAt(59 * 1000))).toBe('287082');
    expect(totpAt(secret, stepAt(1111111109 * 1000))).toBe('081804');
    expect(totpAt(secret, stepAt(2000000000 * 1000))).toBe('279037');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
  });
});

describe('authenticator app', () => {
  test('set up, then every login needs a fresh code; recovery codes work once; a code works once', async () => {
    const { user, token } = await person();
    const setup = await request(app).post('/api/me/mfa/totp').set(auth(token)).expect(200);
    expect(setup.body.qr).toMatch(/^data:image\/png;base64,/);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/MediMind%3A/);
    const now = stepAt(Date.now());

    await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'totp', code: '000000', password: PASSWORD }).expect(400);
    await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'totp', code: totpAt(setup.body.secret, now), password: 'wrong' }).expect(400);
    const on = await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'totp', code: totpAt(setup.body.secret, now), password: PASSWORD }).expect(200);
    expect(on.body.recoveryCodes).toHaveLength(10);
    expect(on.body.user.mfa).toMatchObject({ method: 'totp', recoveryCodesLeft: 10 });
    const stored = await User.findById(user._id);
    expect(stored.mfa.totpSecret).not.toContain(setup.body.secret);

    const first = await login(user.email).expect(200);
    expect(first.body).toMatchObject({ mfaRequired: true, method: 'totp' });
    expect(first.body.accessToken).toBeUndefined();
    // The second-step token is not an access token.
    await request(app).get('/api/me').set(auth(first.body.mfaToken)).expect(401);
    // The code already used to turn it on can't be used again.
    await request(app).post('/api/auth/mfa').send({ mfaToken: first.body.mfaToken, code: totpAt(setup.body.secret, now) }).expect(400);
    const done = await request(app).post('/api/auth/mfa').send({ mfaToken: first.body.mfaToken, code: totpAt(setup.body.secret, now + 1) }).expect(200);
    expect(done.body.accessToken).toBeTruthy();

    const second = await login(user.email);
    const recovery = on.body.recoveryCodes[0];
    await request(app).post('/api/auth/mfa').send({ mfaToken: second.body.mfaToken, recoveryCode: recovery.toUpperCase() }).expect(200);
    await request(app).post('/api/auth/mfa').send({ mfaToken: second.body.mfaToken, recoveryCode: recovery }).expect(400);
    expect((await User.findById(user._id)).mfa.recoveryCodes).toHaveLength(9);
  });

  test('five wrong codes lock the second step for 15 minutes', async () => {
    const { user, token } = await person();
    const setup = await request(app).post('/api/me/mfa/totp').set(auth(token));
    await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'totp', code: totpAt(setup.body.secret, stepAt(Date.now())), password: PASSWORD }).expect(200);
    const { body } = await login(user.email);
    for (let i = 0; i < 5; i += 1) await request(app).post('/api/auth/mfa').send({ mfaToken: body.mfaToken, code: '000000' }).expect(400);
    const locked = await request(app).post('/api/auth/mfa').send({ mfaToken: body.mfaToken, code: totpAt(setup.body.secret, stepAt(Date.now()) + 1) });
    expect(locked.status).toBe(429);
  });
});

describe('text and email codes', () => {
  test('by text: confirmed when turned on, then a code is texted at every login', async () => {
    const { user, token } = await person();
    const sent = await request(app).post('/api/me/mfa/send-code').set(auth(token)).send({ method: 'sms' }).expect(200);
    expect(sent.body.sentTo).toMatch(/^\*\*\*-\*\*\*-\d{4}$/);
    await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'sms', code: '123456', password: PASSWORD }).expect(200);

    const first = await login(user.email);
    expect(first.body).toMatchObject({ mfaRequired: true, method: 'sms', sentTo: sent.body.sentTo });
    await request(app).post('/api/auth/mfa/resend').send({ mfaToken: first.body.mfaToken }).expect(200);
    await request(app).post('/api/auth/mfa').send({ mfaToken: first.body.mfaToken, code: '123456' }).expect(200);
  });

  test('by email: needs a verified email; a reset link still asks for the second step', async () => {
    const { user, token } = await person();
    await request(app).post('/api/me/mfa/send-code').set(auth(token)).send({ method: 'email' }).expect(200);
    await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'email', code: '123456', password: PASSWORD }).expect(200);

    await request(app).post('/api/auth/forgot-password').send({ email: user.email }).expect(202);
    const link = sentMailForTests.find((m) => /Reset your MediMind password/.test(m.subject)).text.match(/\/reset-password\/([\w-]+)/)[1];
    const reset = await request(app).post(`/api/auth/reset-password/${link}`).send({ password: 'a brand new password' }).expect(200);
    expect(reset.body).toMatchObject({ mfaRequired: true, method: 'email' });
    expect(reset.body.accessToken).toBeUndefined();

    const unverified = await person();
    await User.updateOne({ _id: unverified.user._id, 'channels.kind': 'email' }, { $set: { 'channels.$.verificationStatus': 'unverified' } });
    await request(app).post('/api/me/mfa/send-code').set(auth(unverified.token)).send({ method: 'email' }).expect(400);
  });
});

test('turning it off needs the password; an admin can turn it off for someone locked out', async () => {
  const { user, token } = await person();
  await request(app).post('/api/me/mfa/send-code').set(auth(token)).send({ method: 'sms' });
  await request(app).post('/api/me/mfa/enable').set(auth(token)).send({ method: 'sms', code: '123456', password: PASSWORD }).expect(200);
  await request(app).post('/api/me/mfa/disable').set(auth(token)).send({ password: 'wrong' }).expect(400);

  const admin = await makeUser({ isAdmin: true, accountTypes: [] }, { phone: false });
  await request(app).post(`/api/admin/accounts/${user.id}/reset-mfa`).set(auth(admin.token)).expect(200);
  expect(await AdminLog.exists({ action: 'mfa.reset' })).toBeTruthy();
  const after = await login(user.email).expect(200);
  expect(after.body.accessToken).toBeTruthy();
  await request(app).post(`/api/admin/accounts/${user.id}/reset-mfa`).set(auth(admin.token)).expect(409);
});
