import { Router } from 'express';
import Joi from 'joi';
import mongoose from 'mongoose';
import { requireAuth, requireActive, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { AdminLog, MessageLog, OpsAlert, ProviderAccessRequest, User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';
import { maskContact } from '../utils/contact.js';
import bcrypt from 'bcrypt';
import { canManage, deleteAccount, isMainAdmin, loadManageable, revokeProvider, rolesFor, setDisabled } from '../services/accounts.js';
import { personName } from '../utils/validators.js';
import { clear as clearMfa } from '../services/mfa.js';
import { normalizeChannel } from '../services/channels.js';
import { JOB_INTERVALS, JOB_NAMES, jobsRunning, runJobNow } from '../jobs/agenda.js';
import { env } from '../config/env.js';
import { waitingSteps, skipAhead, runJobsNow } from '../services/demo.js';
import { TIMING, ESCALATION_STEP } from '../services/scheduler/timing.js';

// Admin area: accounts, the care provider queue (routes/providerRequests.js),
// and system health. Admins see identity and relationships, never health
// data. Every action is written to AdminLog.
const router = Router();
router.use(requireAuth, requireActive, requireAdmin);

const log = (req, action, target, details) =>
  AdminLog.create({
    actor: req.user._id,
    action,
    target: target ? { user: target._id, name: target.name, email: target.email, profileId: target.profileId } : undefined,
    details,
  });

const HOUR = 3600 * 1000;

// ---------- Overview ----------

router.get('/overview', async (_req, res) => {
  const since = new Date(Date.now() - 24 * HOUR);
  const [byStatus, providers, pendingRequests, queue, sent24h, failed24h, alerts24h, jobs] = await Promise.all([
    User.aggregate([{ $group: { _id: '$accountStatus', n: { $sum: 1 } } }]),
    User.countDocuments({ 'providerProfile.accessRequest': { $exists: true } }),
    ProviderAccessRequest.countDocuments({ status: 'pending' }),
    MessageLog.countDocuments({ status: { $in: ['queued', 'sending'] } }),
    MessageLog.countDocuments({ createdAt: { $gte: since }, status: { $in: ['sent', 'delivered', 'completed', 'no-answer', 'busy'] } }),
    MessageLog.countDocuments({ createdAt: { $gte: since }, status: { $in: ['failed', 'undelivered', 'canceled'] } }),
    OpsAlert.countDocuments({ createdAt: { $gte: since } }),
    jobStatuses(),
  ]);
  const status = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  res.json({
    accounts: {
      total: Object.values(status).reduce((a, b) => a + b, 0),
      active: status.active || 0,
      pendingVerification: status.pending_verification || 0,
      disabled: status.disabled || 0,
      providers,
    },
    pendingRequests,
    messages: { queued: queue, sent24h, failed24h },
    opsAlerts24h: alerts24h,
    jobs: { running: jobsRunning(), problems: jobs.filter((j) => ['failing', 'overdue'].includes(j.health)).length, total: jobs.length },
  });
});

// ---------- Accounts ----------

const ROLE_FILTERS = ['all', 'patient', 'caretaker', 'provider', 'admin', 'none'];

router.get(
  '/accounts',
  validate({
    query: Joi.object({
      q: Joi.string().trim().max(100).allow(''),
      role: Joi.string().valid(...ROLE_FILTERS).default('all'),
      status: Joi.string().valid('all', 'active', 'pending_verification', 'disabled').default('all'),
      page: Joi.number().integer().min(1).default(1),
      pageSize: Joi.number().integer().min(5).max(100).default(25),
    }),
  }),
  async (req, res) => {
    const { q, role, status, page, pageSize } = req.valid.query;
    const filter = {};
    if (status !== 'all') filter.accountStatus = status;
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: re }, { email: re }, { profileId: re }];
    }
    // Roles are derived, so filter after computing them. Fine at this
    // project's scale (hundreds of accounts).
    const users = await User.find(filter).sort({ createdAt: -1 }).limit(2000);
    const roles = await rolesFor(users);
    const rows = users
      .map((u) => ({ u, r: roles.get(String(u._id)) }))
      .filter(({ r }) => role === 'all' || (role === 'none' ? !r.roles.length : r.roles.includes(role)));

    const items = rows.slice((page - 1) * pageSize, page * pageSize).map(({ u, r }) => {
      const phone = u.channels.find((c) => c.kind === 'phone' && c.verificationStatus === 'verified') || u.channels.find((c) => c.kind === 'phone');
      return {
        id: u._id,
        profileId: u.profileId,
        name: u.name,
        email: u.email,
        phone: phone ? maskContact({ kind: 'phone', value: phone.value }) : null,
        status: u.accountStatus,
        roles: r.roles,
        links: r.links,
        practice: u.providerProfile?.practice,
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt || null,
        isYou: u._id.equals(req.user._id),
        manageable: canManage(req.user, u),
        mfa: Boolean(u.mfa?.method),
        mainAdmin: isMainAdmin(u),
      };
    });
    res.json({ items, total: rows.length, page, pageSize, canAddAdmins: true });
  },
);

router.post('/accounts/:id/disable', validate({ body: Joi.object({ reason: Joi.string().trim().max(300).allow('') }) }), async (req, res) => {
  const user = await loadManageable(req.user, req.params.id);
  if (user.accountStatus === 'disabled') throw new HttpError(409, 'Already disabled');
  await setDisabled(user, true);
  await log(req, 'account.disabled', user, { reason: req.valid.body.reason || undefined });
  res.json({ status: user.accountStatus });
});

router.post('/accounts/:id/enable', async (req, res) => {
  const user = await loadManageable(req.user, req.params.id);
  if (user.accountStatus !== 'disabled') throw new HttpError(409, 'This account is not disabled');
  await setDisabled(user, false);
  await log(req, 'account.enabled', user);
  res.json({ status: user.accountStatus });
});

router.post('/accounts/:id/revoke-provider', async (req, res) => {
  const user = await loadManageable(req.user, req.params.id);
  const practice = user.providerProfile?.practice;
  await revokeProvider(user);
  await log(req, 'provider.revoked', user, { practice });
  res.json({ isProvider: false });
});

// Another admin account, ready to use: no setup link. Its email starts
// unverified; the new admin can verify it under Contact methods. Any admin
// can add one; only the main admin can change admin accounts afterwards.
router.post(
  '/admins',
  validate({
    body: Joi.object({
      firstName: personName.required(),
      lastName: personName.required(),
      email: Joi.string().email({ tlds: { allow: false } }).required(),
      password: Joi.string().min(10).max(128).required(),
    }),
  }),
  async (req, res) => {
    const { firstName, lastName, password } = req.valid.body;
    const email = normalizeChannel('email', req.valid.body.email);
    if (await User.exists({ email })) throw new HttpError(409, 'An account with that email already exists');
    const admin = await User.create({
      firstName,
      lastName,
      email,
      passwordHash: await bcrypt.hash(password, 12),
      timezone: req.user.timezone,
      isAdmin: true,
      accountStatus: 'active',
      accountTypes: [],
      channels: [{ kind: 'email', value: email }],
    });
    await log(req, 'admin.created', admin);
    res.status(201).json({ id: admin._id, name: admin.name, email: admin.email });
  },
);

// Someone locked out of two-step login (lost phone and recovery codes):
// turns it off so they can log in with their password and set it up again.
router.post('/accounts/:id/reset-mfa', async (req, res) => {
  const user = await loadManageable(req.user, req.params.id);
  if (!user.mfa?.method) throw new HttpError(409, 'Two-step login is already off for this account');
  clearMfa(user);
  await user.save();
  await log(req, 'mfa.reset', user);
  res.json({ ok: true });
});

// Permanent. The admin must type the account's email to confirm.
router.delete('/accounts/:id', validate({ body: Joi.object({ confirmEmail: Joi.string().trim().required() }) }), async (req, res) => {
  const user = await loadManageable(req.user, req.params.id);
  if (req.valid.body.confirmEmail.toLowerCase() !== user.email) {
    throw new HttpError(400, "The email you typed doesn't match this account");
  }
  const target = { _id: user._id, name: user.name, email: user.email, profileId: user.profileId };
  const removed = await deleteAccount(user);
  await log(req, 'account.deleted', target, { removed });
  res.json({ deleted: true, removed });
});

// ---------- System ----------

// Health of each scheduled job, from Agenda's own records.
async function jobStatuses() {
  const docs = await mongoose.connection.db.collection('agendaJobs').find({ name: { $in: JOB_NAMES } }, { projection: { data: 0 } }).toArray();
  const now = Date.now();
  return JOB_NAMES.map((name) => {
    const j = docs.find((d) => d.name === name);
    if (!j) return { name, interval: JOB_INTERVALS[name], health: 'not_scheduled' };
    const running = Boolean(j.lockedAt) && (!j.lastFinishedAt || j.lockedAt > j.lastFinishedAt);
    const failedLast = j.failedAt && (!j.lastFinishedAt || j.failedAt >= j.lastFinishedAt) && j.failCount;
    // Overdue: should have started more than 2 minutes ago and hasn't.
    const overdue = !running && j.nextRunAt && now - new Date(j.nextRunAt).getTime() > 2 * 60 * 1000;
    return {
      name,
      interval: j.repeatInterval || JOB_INTERVALS[name],
      lastRunAt: j.lastRunAt,
      lastFinishedAt: j.lastFinishedAt,
      nextRunAt: j.nextRunAt,
      failCount: j.failCount || 0,
      failReason: j.failReason || null,
      failedAt: j.failedAt || null,
      disabled: Boolean(j.disabled),
      health: running ? 'running' : failedLast ? 'failing' : overdue ? 'overdue' : !j.lastRunAt ? 'waiting' : 'ok',
    };
  });
}

router.get('/jobs', async (_req, res) => {
  res.json({ running: jobsRunning(), jobsEnabled: env.jobsEnabled, jobs: await jobStatuses() });
});

router.post('/jobs/:name/run', async (req, res) => {
  try {
    await runJobNow(req.params.name);
  } catch (err) {
    throw new HttpError(err.status || 500, err.message);
  }
  await log(req, 'job.run', null, { job: req.params.name });
  res.status(202).json({ queued: true });
});

router.get('/ops-alerts', async (_req, res) => {
  const alerts = await OpsAlert.find().sort({ createdAt: -1 }).limit(50).lean();
  res.json({ alerts: alerts.map((a) => ({ id: a._id, kind: a.kind, message: a.message, at: a.createdAt, emailed: Boolean(a.emailedAt) })) });
});

router.get('/log', async (_req, res) => {
  const entries = await AdminLog.find().populate('actor', 'name').sort({ at: -1 }).limit(100).lean();
  res.json({
    entries: entries.map((e) => ({ id: e._id, action: e.action, actor: e.actor?.name, target: e.target, details: e.details, at: e.at })),
  });
});

// ---------- Demo controls ----------
// Only when env.demoControls is on (always in dev; ENABLE_DEMO_CONTROLS in
// production). Every skip and run is in the admin activity log.

const demoOnly = (_req, _res, next) => (env.demoControls ? next() : next(new HttpError(404, 'Not found')));
const minutes = (ms) => Math.round(ms / 60000);

router.get('/demo', demoOnly, async (_req, res) => {
  res.json({
    ...(await waitingSteps()),
    timings: Object.fromEntries(
      Object.entries(TIMING).map(([k, t]) => [k, { followUp: minutes(t.followUpAfter), missed: minutes(t.missedAfter) }]),
    ),
    escalationStep: minutes(ESCALATION_STEP),
  });
});

router.post(
  '/demo/skip',
  demoOnly,
  validate({ body: Joi.object({ type: Joi.string().valid('dose', 'alert').required(), id: Joi.string().hex().length(24).required() }) }),
  async (req, res) => {
    const done = await skipAhead(req.valid.body);
    await log(req, 'demo.skip', done.patient, { type: req.valid.body.type, step: done.step, doses: done.count });
    res.json({ step: done.step, patient: done.patient?.name });
  },
);

router.post('/demo/run', demoOnly, async (req, res) => {
  const result = await runJobsNow();
  await log(req, 'demo.run', null, result);
  res.json(result);
});

export default router;
