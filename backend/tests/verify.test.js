import { DevVerification } from '../src/models/index.js';
import { drivers } from '../src/services/verify/index.js';
import { sentMailForTests } from '../src/services/mailer.js';
import { startDb, stopDb, clearDb } from './setup.js';

// With Twilio Verify on, email codes are still issued by MediMind and sent
// through its own mail (Resend), since Verify can only email via SendGrid.
// Tests use the fixed code 123456.

beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => {
  sentMailForTests.length = 0;
  await clearDb();
});

const twilio = drivers.twilio;
const email = 'new.patient@example.test';

test('Twilio mode: an email code goes out by email, not through Twilio, and works once', async () => {
  await twilio.send({ kind: 'email', value: email });
  expect(sentMailForTests).toHaveLength(1);
  expect(sentMailForTests[0]).toMatchObject({ to: email, subject: 'Your MediMind verification code' });
  expect(sentMailForTests[0].text).toMatch(/Your MediMind verification code is 123456\. It expires in 10 minutes\./);

  expect(await twilio.check({ value: email, code: '000000' })).toBe(false);
  expect(await twilio.check({ value: email, code: '123456' })).toBe(true);
  // Used up.
  expect(await twilio.check({ value: email, code: '123456' })).toBe(false);
});

test('an email code stops working after five wrong tries', async () => {
  await twilio.send({ kind: 'email', value: email });
  for (let i = 0; i < 5; i += 1) expect(await twilio.check({ value: email, code: '999999' })).toBe(false);
  expect(await twilio.check({ value: email, code: '123456' })).toBe(false);
});

test('an email code expires after 10 minutes', async () => {
  await twilio.send({ kind: 'email', value: email });
  await DevVerification.updateOne({ to: email }, { $set: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } });
  expect(await twilio.check({ value: email, code: '123456' })).toBe(false);
});

test('a new code replaces the previous one', async () => {
  await twilio.send({ kind: 'email', value: email });
  await twilio.send({ kind: 'email', value: email });
  expect(await DevVerification.countDocuments({ to: email })).toBe(1);
});
