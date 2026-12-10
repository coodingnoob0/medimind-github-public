import request from 'supertest';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app.js';
import { User } from '../src/models/index.js';
import { sentMailForTests } from '../src/services/mailer.js';
import { startDb, stopDb, clearDb, makeUser } from './setup.js';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => {
  sentMailForTests.length = 0;
  await clearDb();
});

async function withPassword(overrides = {}) {
  const made = await makeUser(overrides);
  made.user.passwordHash = await bcrypt.hash('old password 123', 4);
  await made.user.save();
  return made;
}
const linkIn = (mail) => mail.text.match(/\/reset-password\/([\w-]+)/)[1];
const login = (email, password) => request(app).post('/api/auth/login').send({ email, password });

test('forgot password: emailed one-time link sets a new password and signs out other sessions', async () => {
  const { user } = await withPassword();
  const res = await request(app).post('/api/auth/forgot-password').send({ email: user.email.toUpperCase() });
  expect(res.status).toBe(202);
  expect(sentMailForTests).toHaveLength(1);
  expect(sentMailForTests[0]).toMatchObject({ to: user.email, subject: 'Reset your MediMind password' });
  const token = linkIn(sentMailForTests[0]);

  expect((await request(app).get(`/api/auth/reset-password/${token}`).expect(200)).body).toEqual({ email: user.email });
  const reset = await request(app).post(`/api/auth/reset-password/${token}`).send({ password: 'brand new password' }).expect(200);
  expect(reset.body.accessToken).toBeTruthy();
  expect(sentMailForTests[1].subject).toBe('Your MediMind password was changed');

  expect((await login(user.email, 'old password 123')).status).toBe(401);
  expect((await login(user.email, 'brand new password')).status).toBe(200);
  expect((await User.findById(user._id)).tokenVersion).toBe(user.tokenVersion + 1);

  // The link works once.
  await request(app).post(`/api/auth/reset-password/${token}`).send({ password: 'another password 1' }).expect(404);
});

test('the reply never reveals whether an account exists, and disabled accounts get no link', async () => {
  const unknown = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@example.test' });
  const { user } = await withPassword({ accountStatus: 'disabled' });
  const disabled = await request(app).post('/api/auth/forgot-password').send({ email: user.email });
  expect([unknown.status, disabled.status]).toEqual([202, 202]);
  expect(unknown.body).toEqual(disabled.body);
  expect(sentMailForTests).toHaveLength(0);
});

test('an expired link, or one replaced by a newer request, is refused', async () => {
  const { user } = await withPassword();
  await request(app).post('/api/auth/forgot-password').send({ email: user.email });
  const first = linkIn(sentMailForTests[0]);
  await request(app).post('/api/auth/forgot-password').send({ email: user.email });
  const second = linkIn(sentMailForTests[1]);
  await request(app).get(`/api/auth/reset-password/${first}`).expect(404);

  await User.updateOne({ _id: user._id }, { $set: { passwordResetExpires: new Date(Date.now() - 1000) } });
  await request(app).post(`/api/auth/reset-password/${second}`).send({ password: 'brand new password' }).expect(404);
});
