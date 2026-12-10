import { Router } from 'express';
import Joi from 'joi';
import mongoose from 'mongoose';
import { requireAuth, requireActive, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { publicFormLimiter } from '../middleware/rateLimit.js';
import { ProviderAccessRequest, User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';
import { randomToken, sha256 } from '../utils/crypto.js';
import { sendMail } from '../services/mailer.js';
import { env } from '../config/env.js';
import { personName } from '../utils/validators.js';

// Care providers never self-register. Public request form -> admin review
// -> only on approval is a User created (or an existing one granted a
// provider profile) and a setup email sent.
const router = Router();

router.post(
  '/',
  publicFormLimiter,
  validate({
    body: Joi.object({
      firstName: personName.required(),
      lastName: personName.required(),
      email: Joi.string().email({ tlds: { allow: false } }).required(),
      practice: Joi.string().trim().min(1).max(150).required(),
      professionalId: Joi.string().trim().max(60).allow(''),
    }),
  }),
  async (req, res) => {
    const token = randomToken();
    const email = req.valid.body.email.toLowerCase();
    if (await ProviderAccessRequest.exists({ email, status: 'pending' })) {
      throw new HttpError(409, 'There is already a pending request for this email');
    }
    await ProviderAccessRequest.create({ ...req.valid.body, email, statusTokenHash: sha256(token) });
    const statusUrl = `${env.appBaseUrl}/provider-access/status/${token}`;
    await sendMail({
      to: email,
      subject: 'MediMind care provider access request received',
      text: `We received your request for care provider access. No account exists yet; an administrator will review it.\n\nCheck its status any time: ${statusUrl}`,
    });
    // The token is returned once so the confirmation screen can link to the
    // status page; it's also in the email.
    res.status(201).json({ statusToken: token });
  },
);

router.get('/status/:token', async (req, res) => {
  const request = await ProviderAccessRequest.findOne({ statusTokenHash: sha256(req.params.token) }).lean();
  if (!request) throw new HttpError(404, 'Request not found');
  res.json({
    name: request.name,
    practice: request.practice,
    status: request.status,
    submittedAt: request.createdAt,
    reviewedAt: request.reviewedAt,
    rejectionReason: request.status === 'rejected' ? request.rejectionReason || null : null,
  });
});

// ---------- Admin ----------

const admin = [requireAuth, requireActive, requireAdmin];

router.get('/', admin, async (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
  const requests = await ProviderAccessRequest.find({ status }).sort({ createdAt: 1 }).lean();
  res.json({
    requests: requests.map((r) => ({
      id: r._id,
      name: r.name,
      firstName: r.firstName,
      lastName: r.lastName,
      email: r.email,
      practice: r.practice,
      professionalId: r.professionalId,
      status: r.status,
      submittedAt: r.createdAt,
      reviewedAt: r.reviewedAt,
    })),
  });
});

async function loadPending(id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Request not found');
  const request = await ProviderAccessRequest.findOne({ _id: id, status: 'pending' });
  if (!request) throw new HttpError(404, 'Request not found or already reviewed');
  return request;
}

router.post('/:id/approve', admin, async (req, res) => {
  const request = await loadPending(req.params.id);
  const providerProfile = {
    practice: request.practice,
    professionalId: request.professionalId,
    accessRequest: request._id,
  };

  // One person can hold several roles: an existing account just gains a
  // provider profile.
  let user = await User.findOne({ email: request.email });
  let setupUrl = null;
  if (user) {
    user.providerProfile = providerProfile;
    await user.save();
  } else {
    const token = randomToken();
    user = await User.create({
      firstName: request.firstName,
      lastName: request.lastName,
      email: request.email,
      timezone: 'America/Vancouver', // replaced during setup
      providerProfile,
      channels: [{ kind: 'email', value: request.email }],
      setupTokenHash: sha256(token),
      setupTokenExpires: new Date(Date.now() + 7 * 24 * 3600 * 1000),
    });
    setupUrl = `${env.appBaseUrl}/provider-setup/${token}`;
  }

  request.status = 'approved';
  request.reviewedBy = req.user._id;
  request.reviewedAt = new Date();
  request.createdUser = user._id;
  await request.save();

  await sendMail({
    to: request.email,
    subject: 'Your MediMind care provider access was approved',
    text: setupUrl
      ? `Your request was approved. Set up your account (set a password and verify your phone) within 7 days:\n\n${setupUrl}`
      : `Your request was approved. Log in to your existing MediMind account to use the care provider dashboard: ${env.appBaseUrl}/login`,
  });
  res.json({ status: 'approved', userId: user._id });
});

router.post(
  '/:id/reject',
  admin,
  validate({ body: Joi.object({ reason: Joi.string().trim().max(500).allow('') }) }),
  async (req, res) => {
    const request = await loadPending(req.params.id);
    request.status = 'rejected';
    request.rejectionReason = req.valid.body.reason || undefined;
    request.reviewedBy = req.user._id;
    request.reviewedAt = new Date();
    await request.save();
    await sendMail({
      to: request.email,
      subject: 'Your MediMind care provider access request',
      text: `Your request for care provider access was not approved. No account was created.${
        request.rejectionReason ? `\n\nReason: ${request.rejectionReason}` : ''
      }`,
    });
    res.json({ status: 'rejected' });
  },
);

export default router;
