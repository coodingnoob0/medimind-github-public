import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { env } from '../config/env.js';
import { User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';
import { maskContact } from '../utils/contact.js';
import { seal, open } from '../utils/secretBox.js';
import { matchTotp, newTotpSecret, otpauthUrl } from '../utils/totp.js';
import { verify } from './verify/index.js';
import { audit, bySelf } from './audit.js';

// Two-step login, optional for everyone. After the password, the person
// proves a second thing with one of:
//   totp   a 6-digit code from an authenticator app
//   sms    a code texted to their verified phone (Twilio Verify)
//   email  a code emailed to their verified email (MediMind code, Resend)
// plus 10 single-use recovery codes for when that's not to hand. An admin
// can turn it off for someone who is locked out.

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const RECOVERY_CODES = 10;
// Signs the short-lived "password was right, now the second step" token.
// Its own key, so it can never be used as an access token.
const challengeKey = crypto.createHash('sha256').update(`medimind-mfa-login:${env.jwt.accessSecret}`).digest('hex');

const hashCode = (code) => crypto.createHash('sha256').update(String(code).toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
const verifiedPhone = (user) => user.channels.find((c) => c.kind === 'phone' && c.verificationStatus === 'verified');
const verifiedEmail = (user) => user.channels.find((c) => c.kind === 'email' && c.value === user.email && c.verificationStatus === 'verified');

function destination(user, method) {
  const channel = method === 'sms' ? verifiedPhone(user) : method === 'email' ? verifiedEmail(user) : null;
  if (method !== 'totp' && !channel) throw new HttpError(400, method === 'sms' ? 'Verify a phone number first' : 'Verify your email first');
  return channel;
}

async function checkPassword(user, password) {
  const withHash = await User.findById(user._id).select('+passwordHash');
  if (!password || !withHash?.passwordHash || !(await bcrypt.compare(password, withHash.passwordHash))) {
    throw new HttpError(400, 'Your password is incorrect');
  }
}

function newRecoveryCodes(user) {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const raw = crypto.randomBytes(5).toString('hex');
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  user.mfa.recoveryCodes = codes.map(hashCode);
  return codes;
}

// ---------- Settings: turning it on and off ----------

// An authenticator app: a new key to scan. Kept as "pending" until a code
// from the app confirms it was added.
export async function startTotp(user) {
  const secret = newTotpSecret();
  user.mfa.totpPending = seal(secret);
  await user.save();
  const url = otpauthUrl(secret, user.email);
  return { secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}

// Text or email: send a code to confirm the method works before turning it on.
export async function sendSetupCode(user, method) {
  const channel = destination(user, method);
  await verify.send({ kind: channel.kind, value: channel.value, via: 'sms' });
  return { sentTo: maskContact(channel) };
}

export async function enable(user, { method, code, password }) {
  await checkPassword(user, password);
  if (method === 'totp') {
    if (!user.mfa?.totpPending) throw new HttpError(400, 'Start the authenticator app setup first');
    const secret = open(user.mfa.totpPending);
    const step = matchTotp(secret, code);
    if (step === null) throw new HttpError(400, "That code didn't match. Check the time on your phone and try the newest code.");
    user.mfa.totpSecret = user.mfa.totpPending;
    user.mfa.totpLastStep = step;
  } else {
    const channel = destination(user, method);
    if (!(await verify.check({ value: channel.value, code }))) throw new HttpError(400, 'Incorrect or expired code');
    user.mfa.totpSecret = undefined;
  }
  user.mfa.totpPending = undefined;
  user.mfa.method = method;
  user.mfa.enabledAt = new Date();
  user.mfa.failures = 0;
  user.mfa.lockedUntil = undefined;
  const recoveryCodes = newRecoveryCodes(user);
  await user.save();
  await audit(user._id, bySelf(user), 'account', 'mfa.enabled', `Turned on two-step login (${{ totp: 'authenticator app', sms: 'text message', email: 'email' }[method]})`);
  return recoveryCodes;
}

export async function disable(user, password) {
  await checkPassword(user, password);
  clear(user);
  await user.save();
  await audit(user._id, bySelf(user), 'account', 'mfa.disabled', 'Turned off two-step login');
}

export async function regenerateRecoveryCodes(user, password) {
  await checkPassword(user, password);
  if (!user.mfa?.method) throw new HttpError(400, 'Two-step login is off');
  const codes = newRecoveryCodes(user);
  await user.save();
  return codes;
}

export function clear(user) {
  user.mfa = { method: null, failures: 0 };
}

// ---------- Logging in ----------

// The password was right: issue the second-step token, and for text or
// email send the code straight away.
export async function startChallenge(user) {
  const method = user.mfa.method;
  let sentTo;
  if (method === 'sms' || method === 'email') sentTo = (await sendSetupCode(user, method)).sentTo;
  const mfaToken = jwt.sign({ sub: user.id, v: user.tokenVersion }, challengeKey, { expiresIn: '10m' });
  return { mfaRequired: true, mfaToken, method, sentTo };
}

export async function userForChallenge(mfaToken) {
  let payload;
  try {
    payload = jwt.verify(String(mfaToken || ''), challengeKey);
  } catch {
    throw new HttpError(401, 'That took too long. Log in again.');
  }
  const user = await User.findById(payload.sub);
  if (!user || user.accountStatus === 'disabled' || user.tokenVersion !== payload.v || !user.mfa?.method) {
    throw new HttpError(401, 'Log in again.');
  }
  return user;
}

export async function resendChallenge(user) {
  if (!['sms', 'email'].includes(user.mfa.method)) throw new HttpError(400, 'Nothing to resend: use your authenticator app');
  return sendSetupCode(user, user.mfa.method);
}

// Checks the second step. Five wrong tries lock it for 15 minutes.
export async function completeChallenge(user, { code, recoveryCode }) {
  if (user.mfa.lockedUntil && user.mfa.lockedUntil > new Date()) {
    throw new HttpError(429, 'Too many wrong codes. Wait 15 minutes, then log in again.');
  }
  let ok = false;
  if (recoveryCode) {
    const i = user.mfa.recoveryCodes.indexOf(hashCode(recoveryCode));
    if (i >= 0) {
      user.mfa.recoveryCodes.splice(i, 1);
      ok = true;
    }
  } else if (user.mfa.method === 'totp') {
    const step = matchTotp(open(user.mfa.totpSecret), code);
    // A code can't be used twice, even inside its 30 seconds.
    if (step !== null && step > (user.mfa.totpLastStep ?? -1)) {
      user.mfa.totpLastStep = step;
      ok = true;
    }
  } else {
    const channel = destination(user, user.mfa.method);
    ok = await verify.check({ value: channel.value, code });
  }
  if (!ok) {
    user.mfa.failures = (user.mfa.failures || 0) + 1;
    if (user.mfa.failures >= MAX_FAILURES) {
      user.mfa.failures = 0;
      user.mfa.lockedUntil = new Date(Date.now() + LOCK_MS);
    }
    await user.save();
    throw new HttpError(400, recoveryCode ? "That recovery code isn't valid or was already used" : 'Incorrect or expired code');
  }
  user.mfa.failures = 0;
  user.mfa.lockedUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();
  if (recoveryCode) {
    await audit(user._id, bySelf(user), 'account', 'mfa.recovery_used', `Logged in with a recovery code (${user.mfa.recoveryCodes.length} left)`);
  }
  return user;
}
