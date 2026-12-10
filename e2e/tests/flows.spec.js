import { test, expect } from '@playwright/test';
import { API, PASSWORD, adminToken, apiLogin, latestEmail, login, logout, randomPhone, signUp, unique, verifyChannels } from './helpers.js';

const shots = (name) => ({ path: `screenshots/${name}.png`, fullPage: true });

test.describe.configure({ mode: 'serial' });

const id = unique();
const patient = { name: `Pat Tester ${id}`, email: `pat-${id}@e2e.test`, phone: randomPhone() };
const caretaker = { name: `Cara Tester ${id}`, email: `cara-${id}@e2e.test`, phone: randomPhone() };

test('login page: one signup for everyone, and the separate care provider request', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('link', { name: 'New to MediMind? Create an account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Are you a care provider? Request access.' })).toBeVisible();
  await expect(page.getByText(/caregiver\? Sign up|New patient\?/)).toHaveCount(0);
  await page.screenshot(shots('01-login'));
});

test('patient signs up, verifies both channels, and adds a medication from DPD search', async ({ page }) => {
  await signUp(page, { kind: 'patient', ...patient });
  // Nobody picks a role at signup: a new account starts on Get started.
  await expect(page).toHaveURL(/\/get-started/);
  await page.screenshot(shots('02-get-started'));
  await page.getByRole('button', { name: 'Add my first medication' }).click();
  await expect(page).toHaveURL(/\/me\/medications\/new/);
  await page.getByRole('combobox').fill('metformin');
  await page.getByRole('option').first().click();
  await expect(page.getByText('Health Canada product information')).toBeVisible();
  await page.getByLabel('Time 1').fill('08:00');
  await page.screenshot(shots('03-add-medication'));
  await page.getByRole('button', { name: 'Add medication' }).click();
  await expect(page.getByRole('heading', { name: /Metformin/i })).toBeVisible();
  await page.screenshot(shots('04-medication-detail'));

  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await expect(page.getByText('No caretaker linked yet')).toBeVisible();
  // Only half the app is in use: the other half is offered, not forced.
  await expect(page.getByRole('link', { name: 'Help someone you care for' })).toBeVisible();
});

test('caretaker signs up to an empty state, gets invited, accepts, and sees the patient with a banner', async ({ page }) => {
  await signUp(page, { kind: 'caretaker', ...caretaker });
  await expect(page).toHaveURL(/\/get-started/);
  await page.getByRole('button', { name: 'Connect with someone' }).click();
  await expect(page).toHaveURL(/\/caretaking$/);
  await expect(page.getByText("You're not linked to anyone yet")).toBeVisible();
  await expect(page.getByRole('link', { name: 'Track my own medications' })).toBeVisible();
  await page.screenshot(shots('05-caretaker-empty'));
  await logout(page);

  // Patient invites the caretaker.
  await login(page, patient.email);
  await page.getByRole('link', { name: 'Caretakers' }).first().click();
  await page.getByRole('button', { name: 'Add caretaker' }).click();
  await page.getByLabel('Caretaker email, phone or Profile ID').fill(caretaker.email);
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByText('waiting for them to accept')).toBeVisible();
  await logout(page);

  // Caretaker accepts from their home page.
  await login(page, caretaker.email);
  await expect(page.getByText('invited you to be their caretaker')).toBeVisible();
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('main').getByRole('link', { name: new RegExp(patient.name) }).click();
  await expect(page.getByText('Viewing', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText(patient.name, { exact: true })).toBeVisible();
  await page.screenshot(shots('06-caretaker-viewing-patient'));

  // Read-only caretaker: add medication is disabled with a reason, not hidden.
  await page.getByRole('link', { name: 'Medications' }).first().click();
  await expect(page.getByRole('button', { name: 'Add medication' })).toBeDisabled();
  await expect(page.getByText('You have read-only access. The patient can give you edit access.')).toBeVisible();
  // No caretaker/provider management in this context.
  await expect(page.getByRole('link', { name: 'Caretakers' })).toHaveCount(0);
  await logout(page);
});

test('patient manages the caretaker: primary, edit access; then revocation cuts access immediately', async ({ page, browser }) => {
  await login(page, patient.email);
  await page.getByRole('link', { name: 'Caretakers' }).first().click();
  await page.getByRole('radio', { name: 'Edit' }).click();
  await page.locator('label').filter({ hasText: /^Primary$/ }).click();
  await expect(page.getByRole('radio', { name: 'Edit' })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot(shots('07-caretaker-management'));

  // Caretaker is logged in elsewhere with a live session.
  const ctx = await browser.newContext();
  const cpage = await ctx.newPage();
  await login(cpage, caretaker.email);
  await expect(cpage.getByRole('main').getByRole('link', { name: new RegExp(patient.name) })).toBeVisible();

  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Remove caretaker' }).click();
  await expect(page.getByText('No caretakers yet')).toBeVisible();

  // Same session, very next request: access is gone.
  const token = await apiLogin(cpage.request, caretaker.email);
  const me = await (await cpage.request.get(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const patientId = me.contexts.find((c) => c.type === 'caretaker')?.patients?.[0]?.id;
  expect(patientId).toBeUndefined();
  await cpage.reload();
  await expect(cpage.getByText("You're not linked to anyone yet")).toBeVisible();
  await ctx.close();
});

test('reminder → SMS → reply 1 → dose shows as taken', async ({ page }) => {
  await login(page, patient.email);
  const token = await apiLogin(page.request, patient.email);
  const auth = { Authorization: `Bearer ${token}` };
  const dev = { Authorization: `Bearer ${await adminToken()}` };
  const me = await (await page.request.get(`${API}/me`, { headers: auth })).json();

  // Schedule a dose one to two minutes from now, in the patient's timezone.
  const soon = new Date(Date.now() + 90 * 1000);
  const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Vancouver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(soon);
  const created = await page.request.post(`${API}/patients/${me.user.id}/medications`, {
    headers: auth,
    data: { name: `E2E Pill ${hhmm}`, scheduleType: 'scheduled', schedule: { times: [hhmm] } },
  });
  expect(created.ok()).toBeTruthy();

  // Wait until due, then run the jobs (they also run on their own schedule).
  const phone = me.user.channels.find((c) => c.kind === 'phone').value;
  let reminder;
  for (let i = 0; i < 40 && !reminder; i += 1) {
    await page.request.post(`${API}/dev/tick`, { headers: dev });
    const outbox = await (await page.request.get(`${API}/dev/outbox`, { headers: dev })).json();
    reminder = outbox.messages.find((m) => m.to === phone && m.kind === 'reminder');
    if (!reminder) await page.waitForTimeout(5000);
  }
  expect(reminder, 'a reminder SMS was queued and sent').toBeTruthy();
  // Texts name the medication, so a reply can be about a specific one.
  expect(reminder.body).toMatch(new RegExp(`medication: E2E Pill ${hhmm}\\. Reply 1 if you took it`));

  // Dev tools are admin-only.
  expect((await page.request.get(`${API}/dev/outbox`, { headers: auth })).status()).toBe(403);
  const reply = await page.request.post(`${API}/dev/sms`, { headers: dev, data: { from: phone, body: '1' } });
  expect((await reply.json()).reply).toMatch(/Recorded as taken: E2E Pill .*Reply UNDO within 10 min/s);

  await page.goto('/me/dashboard');
  await expect(page.getByText(/Taken .* by text reply/).first()).toBeVisible();
  await page.screenshot(shots('09-dashboard-taken'));

  // The confirmation, and the text that prompted it, are in the activity trail.
  await page.getByRole('link', { name: 'Activity' }).first().click();
  await expect(page.getByText(/Marked as taken: E2E Pill .* by text reply/)).toBeVisible();
  await expect(page.getByText('Reminder text to you').first()).toBeVisible();
  await page.screenshot(shots('09b-activity'));
});

test('care provider: request → admin approval → setup → dashboard; nothing exists before approval', async ({ page }) => {
  const doc = { name: `Dr. Ada ${id}`, email: `ada-${id}@clinic.e2e.test`, phone: randomPhone() };
  await page.goto('/provider-access');
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.getByLabel('First name').fill('Ada');
  await page.getByLabel('Last name').fill(doc.name.replace('Dr. Ada ', ''));
  await page.getByLabel('Work email').fill(doc.email);
  await page.getByLabel('Practice or organization').fill('Harbour Clinic');
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByText('No account exists yet')).toBeVisible();
  await page.getByRole('link', { name: 'Check request status' }).click();
  await expect(page.getByText('Pending review')).toBeVisible();

  // An account doesn't exist yet: logging in fails.
  const noAccount = await page.request.post(`${API}/auth/login`, { data: { email: doc.email, password: PASSWORD } });
  expect(noAccount.status()).toBe(401);

  await login(page, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Admin overview' })).toBeVisible();
  await page.getByRole('link', { name: 'Provider Requests' }).click();
  await expect(page.getByRole('heading', { name: 'Care provider requests' })).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: doc.email });
  await page.screenshot(shots('10-admin-queue'));
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row).toHaveCount(0);
  await logout(page);

  const mail = await latestEmail(page.request, doc.email, /approved/);
  const setupPath = mail.match(/\/provider-setup\/[\w-]+/)[0];
  await page.goto(setupPath);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel('Mobile phone').fill(doc.phone);
  await page.getByRole('button', { name: 'Continue' }).click();
  await verifyChannels(page, { email: doc.email, phone: doc.phone });
  await expect(page).toHaveURL(/\/provider/);
  await expect(page.getByRole('heading', { name: 'My Patients' })).toBeVisible();

  // Provider sends a link request to the patient; the patient approves.
  await page.getByRole('link', { name: 'Add a patient' }).click();
  await page.getByLabel('Patient email, phone or Profile ID').fill(patient.email);
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('Waiting for patient')).toBeVisible();
  await logout(page);

  await login(page, patient.email);
  await page.getByRole('link', { name: 'Care Providers' }).first().click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Harbour Clinic')).toBeVisible();
  await logout(page);

  await login(page, doc.email);
  await expect(page.getByRole('cell', { name: new RegExp(patient.name) })).toBeVisible();
  await page.screenshot(shots('11-provider-dashboard'));
  await page.getByRole('link', { name: 'Alert Rules' }).click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByText('No confirmed dose for 24+ hours after a miss')).toBeVisible();
  await page.screenshot(shots('12-alert-rules'));
});
