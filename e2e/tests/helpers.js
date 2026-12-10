import { expect, request as playwrightRequest } from '@playwright/test';

const API = `${process.env.BASE_URL || 'http://localhost:5173'}/api`;

export const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const randomPhone = () => `604555${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
export const PASSWORD = 'e2e password 123';

// The dev tools (outbox, act-as-phone, run jobs) are admin-only. Logged in
// from a separate request context so the admin's refresh cookie never lands
// in the browser under test.
export async function adminToken() {
  const ctx = await playwrightRequest.newContext();
  try {
    return await apiLogin(ctx, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  } finally {
    await ctx.dispose();
  }
}

export async function apiLogin(request, email, password = PASSWORD) {
  const res = await request.post(`${API}/auth/login`, { data: { email, password } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).accessToken;
}

// Latest email to `to`. Test addresses (.test) are never sent through
// Resend; the backend keeps them in the admin-only dev outbox.
export async function latestEmail(request, to, subjectMatch) {
  const headers = { Authorization: `Bearer ${await adminToken()}` };
  for (let i = 0; i < 30; i += 1) {
    const res = await request.get(`${API}/dev/outbox`, { headers });
    const { emails = [] } = await res.json();
    const hit = emails.find((m) => m.to === to && (!subjectMatch || subjectMatch.test(m.subject)));
    if (hit) return hit.text;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No email to ${to}`);
}

// Verification code texted/called to a phone (console driver outbox).
export async function phoneCode(request, token, phoneE164) {
  for (let i = 0; i < 30; i += 1) {
    const res = await request.get(`${API}/dev/outbox`, { headers: { Authorization: `Bearer ${token}` } });
    const { verificationCodes } = await res.json();
    const hit = verificationCodes.find((v) => v.to === phoneE164);
    if (hit) return hit.body.match(/(\d{6})/)[1];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No code for ${phoneE164}`);
}

// Sign up through the UI and complete both verification steps.
export async function signUp(page, { kind = 'patient', name, email, phone }) {
  // One signup for everyone; old caregiver links redirect to it.
  await page.goto(kind === 'caretaker' ? '/signup/caretaker' : '/signup');
  await expect(page).toHaveURL(/\/signup(\?|$)/);
  const [firstName, ...rest] = name.split(' ');
  await page.getByLabel('First name').fill(firstName);
  await page.getByLabel('Last name').fill(rest.join(' '));
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mobile phone').fill(phone);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel('Your timezone').selectOption('America/Vancouver');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Two quick checks' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue to dashboard' })).toBeDisabled();
  await verifyChannels(page, { email, phone });
}

export async function verifyChannels(page, { email, phone }) {
  const request = page.request;
  await page.getByRole('button', { name: 'Send code' }).click();
  const mail = await latestEmail(request, email, /verification code/);
  await page.getByLabel(`Code sent to ${email}`).fill(mail.match(/(\d{6})/)[1]);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Verified').first()).toBeVisible();

  await page.getByRole('button', { name: 'Text me a code' }).click();
  const e164 = `+1${phone.replace(/\D/g, '')}`;
  const token = await adminToken();
  await page.getByLabel(`Code sent to ${e164}`).fill(await phoneCode(request, token, e164));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('button', { name: 'Continue to dashboard' })).toBeEnabled();
  await page.getByRole('button', { name: 'Continue to dashboard' }).click();
}

export async function logout(page) {
  await page.locator('header button[aria-haspopup="menu"]').click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
}

export async function login(page, email, password = PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

export { API };
