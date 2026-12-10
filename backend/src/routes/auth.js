import { Router } from 'express';
import Joi from 'joi';
import bcrypt from 'bcrypt';
import { IANAZone } from 'luxon';
import { User } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { authLimiter, codeLimiter } from '../middleware/rateLimit.js';
import { startChallenge, userForChallenge, completeChallenge, resendChallenge } from '../services/mfa.js';
import { HttpError } from '../utils/httpError.js';
import { randomToken, sha256 } from '../utils/crypto.js';
import { sendMail } from '../services/mailer.js';
import { audit, bySelf } from '../services/audit.js';
import { env } from '../config/env.js';
import { assertPhoneAvailable, normalizeChannel, refreshAccountStatus } from '../services/channels.js';
import { personName, dateOfBirth } from '../utils/validators.js';
import {
  REFRESH_COOKIE,
  issueSession,
  verifyRefreshToken,
  clearRefreshCookie,
  signAccessToken,
  setRefreshCookie,
} from '../services/tokens.js';

// One signup for everyone except care providers: nobody picks a role. What
// an account can do follows from what it has (own medications, links), see
// GET /api/me. There is deliberately no provider signup: provider accounts
// only come from admin approval.
const router = Router();

const timezone = Joi.string()
  .required()
  .custom((tz, helpers) => (IANAZone.isValidZone(tz) ? tz : helpers.error('any.invalid')))
  .messages({ 'any.invalid': 'timezone must be a valid IANA zone' });
const password = Joi.string().min(10).max(128).required();

router.post(
  '/signup',
  authLimiter,
  validate({
    body: Joi.object({
      firstName: personName.required(),
      lastName: personName.required(),
      dateOfBirth,
      email: Joi.string().email({ tlds: { allow: false } }).required(),
      phone: Joi.string().required(),
      password,
      timezone,
      // Accepted from older clients and ignored; never 'provider'.
      accountType: Joi.string().valid('patient', 'caretaker'),
    }),
  }),
  async (req, res) => {
    const { firstName, lastName, dateOfBirth: dob, email, phone, timezone: tz } = req.valid.body;
    const normalizedEmail = normalizeChannel('email', email);
    const normalizedPhone = normalizeChannel('phone', phone);
    if (await User.exists({ email: normalizedEmail })) {
      throw new HttpError(409, 'An account with that email already exists');
    }
    // Refused here, before an account exists, not after the code is entered.
    await assertPhoneAvailable(normalizedPhone);
    const user = await User.create({
      firstName,
      lastName,
      dateOfBirth: dob || undefined,
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(req.valid.body.password, 12),
      timezone: tz,
      accountTypes: [],
      channels: [
        { kind: 'email', value: normalizedEmail },
        { kind: 'phone', value: normalizedPhone },
      ],
    });
    res.status(201).json(issueSession(res, user));
  },
);

router.post(
  '/login',
  authLimiter,
  validate({ body: Joi.object({ email: Joi.string().email({ tlds: { allow: false } }).required(), password: Joi.string().required() }) }),
  async (req, res) => {
    const user = await User.findOne({ email: req.valid.body.email.toLowerCase() }).select('+passwordHash');
    const ok = user?.passwordHash && (await bcrypt.compare(req.valid.body.password, user.passwordHash));
    if (!ok || user.accountStatus === 'disabled') throw new HttpError(401, 'Incorrect email or password');
    // Two-step login on: no session until the second step (POST /mfa).
    if (user.mfa?.method) return res.json(await startChallenge(user));
    user.lastLoginAt = new Date();
    await user.save();
    res.json(issueSession(res, user));
  },
);

// The second step of a two-step login: a code (app, text or email) or a
// recovery code, with the token from POST /login.
router.post(
  '/mfa',
  authLimiter,
  validate({
    body: Joi.object({
      mfaToken: Joi.string().required(),
      code: Joi.string().trim().max(20),
      recoveryCode: Joi.string().trim().max(20),
    }).xor('code', 'recoveryCode'),
  }),
  async (req, res) => {
    const user = await userForChallenge(req.valid.body.mfaToken);
    await completeChallenge(user, req.valid.body);
    res.json(issueSession(res, user));
  },
);

router.post('/mfa/resend', codeLimiter, validate({ body: Joi.object({ mfaToken: Joi.string().required() }) }), async (req, res) => {
  const user = await userForChallenge(req.valid.body.mfaToken);
  res.json(await resendChallenge(user));
});

// Rotates the refresh token on every use.
router.post('/refresh', async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw new HttpError(401, 'No session');
  let payload;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    clearRefreshCookie(res);
    throw new HttpError(401, 'Session expired');
  }
  const user = await User.findById(payload.sub);
  if (!user || user.accountStatus === 'disabled' || user.tokenVersion !== payload.v) {
    clearRefreshCookie(res);
    throw new HttpError(401, 'Session expired');
  }
  setRefreshCookie(res, user);
  res.json({ accessToken: signAccessToken(user), user: user.toSafeJSON() });
});

router.post('/logout', (_req, res) => {
  clearRefreshCookie(res);
  res.status(204).end();
});

router.post('/logout-all', requireAuth, async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  clearRefreshCookie(res);
  res.status(204).end();
});

router.post(
  '/password',
  requireAuth,
  validate({ body: Joi.object({ currentPassword: Joi.string().required(), newPassword: password }) }),
  async (req, res) => {
    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!(await bcrypt.compare(req.valid.body.currentPassword, user.passwordHash))) {
      throw new HttpError(400, 'Current password is incorrect');
    }
    user.passwordHash = await bcrypt.hash(req.valid.body.newPassword, 12);
    user.tokenVersion += 1; // sign out other sessions
    await user.save();
    res.json(issueSession(res, user));
  },
);

// ---------- Forgot password ----------
// A one-time link by email, valid for an hour. The reply is the same
// whether or not an account exists, so the form can't be used to find out
// who has one. Disabled accounts and provider accounts not set up yet get
// nothing (their way back is the admin, or the setup link).

const RESET_TTL_MS = 60 * 60 * 1000;
const resetUrl = (token) => `${env.appBaseUrl}/reset-password/${token}`;
const findByResetToken = (token) =>
  User.findOne({ passwordResetHash: sha256(token), passwordResetExpires: { $gt: new Date() } });

router.post(
  '/forgot-password',
  authLimiter,
  validate({ body: Joi.object({ email: Joi.string().email({ tlds: { allow: false } }).required() }) }),
  async (req, res) => {
    const user = await User.findOne({ email: req.valid.body.email.trim().toLowerCase() }).select('+passwordHash');
    if (user && user.passwordHash && user.accountStatus !== 'disabled') {
      const token = randomToken();
      user.passwordResetHash = sha256(token);
      user.passwordResetExpires = new Date(Date.now() + RESET_TTL_MS);
      await user.save();
      await sendMail({
        to: user.email,
        subject: 'Reset your MediMind password',
        text:
          `Someone (hopefully you) asked to reset the password for your MediMind account.\n\n` +
          `Set a new password here. The link works once, for 1 hour:\n${resetUrl(token)}\n\n` +
          `If you didn't ask for this, ignore this email: your password stays the same.`,
      });
    }
    res.status(202).json({ sent: true });
  },
);

router.get('/reset-password/:token', async (req, res) => {
  const user = await findByResetToken(req.params.token);
  if (!user) throw new HttpError(404, 'This reset link is invalid or has expired. Ask for a new one.');
  res.json({ email: user.email });
});

// Sets the new password, signs out every other session, and signs this
// browser in.
router.post(
  '/reset-password/:token',
  authLimiter,
  validate({ body: Joi.object({ password }) }),
  async (req, res) => {
    const user = await findByResetToken(req.params.token);
    if (!user) throw new HttpError(404, 'This reset link is invalid or has expired. Ask for a new one.');
    user.passwordHash = await bcrypt.hash(req.valid.body.password, 12);
    user.passwordResetHash = undefined;
    user.passwordResetExpires = undefined;
    user.tokenVersion += 1;
    user.lastLoginAt = new Date();
    await user.save();
    await audit(user._id, bySelf(user), 'account', 'password.reset', 'Reset the password from an emailed link');
    await sendMail({
      to: user.email,
      subject: 'Your MediMind password was changed',
      text: `The password for your MediMind account was just changed using a reset link, and other devices were signed out.\n\nIf this wasn't you, reset it again straight away (${env.appBaseUrl}/forgot-password) and tell your care team.`,
    });
    // A reset link proves the email, not the second step.
    if (user.mfa?.method) return res.json(await startChallenge(user));
    res.json(issueSession(res, user));
  },
);

// Provider account activation, from the link in the approval email.
router.get('/provider-setup/:token', async (req, res) => {
  const user = await User.findOne({
    setupTokenHash: sha256(req.params.token),
    setupTokenExpires: { $gt: new Date() },
  });
  if (!user) throw new HttpError(404, 'This setup link is invalid or has expired');
  res.json({ name: user.name, email: user.email });
});

router.post(
  '/provider-setup/:token',
  authLimiter,
  validate({ body: Joi.object({ password, phone: Joi.string().required(), timezone }) }),
  async (req, res) => {
    const user = await User.findOne({
      setupTokenHash: sha256(req.params.token),
      setupTokenExpires: { $gt: new Date() },
    });
    if (!user) throw new HttpError(404, 'This setup link is invalid or has expired');
    user.passwordHash = await bcrypt.hash(req.valid.body.password, 12);
    user.timezone = req.valid.body.timezone;
    const phone = normalizeChannel('phone', req.valid.body.phone);
    if (!user.channels.some((c) => c.kind === 'phone' && c.value === phone)) {
      user.channels.push({ kind: 'phone', value: phone });
    }
    user.setupTokenHash = undefined;
    user.setupTokenExpires = undefined;
    refreshAccountStatus(user);
    await user.save();
    res.json(issueSession(res, user));
  },
);

export default router;
