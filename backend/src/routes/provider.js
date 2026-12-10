import { Router } from 'express';
import Joi from 'joi';
import mongoose from 'mongoose';
import { requireAuth, requireActive, requireProvider } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { AlertRule, DoseOccurrence, PatientProviderLink, ProviderAlert } from '../models/index.js';
import { providerInvitePatient, providerConfirmLink, removeProviderLink } from '../services/links.js';
import { maskContact } from '../utils/contact.js';
import { inviteLimiter } from '../middleware/rateLimit.js';
import { HttpError } from '../utils/httpError.js';

// The care provider's own side: patient list, invites, alert rules.
// Patient data itself is served by /api/patients/:patientId with the
// provider relationship checked there.
const router = Router();
router.use(requireAuth, requireActive, requireProvider);

const STATUS_ORDER = { unacknowledged_issue: 0, recent_missed: 1, on_track: 2 };

router.get('/patients', async (req, res) => {
  const links = await PatientProviderLink.find({ provider: req.user._id, status: 'approved' })
    .populate('patient', 'name email timezone profileId')
    .lean();
  const since30 = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const since72h = new Date(Date.now() - 72 * 3600 * 1000);
  const rows = [];
  for (const link of links) {
    if (!link.patient) continue;
    const pid = link.patient._id;
    const [counts, lastMissed, openAlerts] = await Promise.all([
      DoseOccurrence.aggregate([
        { $match: { patient: pid, scheduledTime: { $gte: since30 } } },
        { $group: { _id: '$state', n: { $sum: 1 } } },
      ]),
      DoseOccurrence.findOne({ patient: pid, state: 'missed' }).sort({ scheduledTime: -1 }).select('scheduledTime').lean(),
      ProviderAlert.countDocuments({ provider: req.user._id, patient: pid, open: true }),
    ]);
    const c = Object.fromEntries(counts.map((r) => [r._id, r.n]));
    const denom = (c.confirmed || 0) + (c.missed || 0) + (c.skipped || 0);
    const status = openAlerts
      ? 'unacknowledged_issue'
      : lastMissed && lastMissed.scheduledTime >= since72h
        ? 'recent_missed'
        : 'on_track';
    rows.push({
      linkId: link._id,
      patientId: pid,
      name: link.patient.name,
      email: link.patient.email,
      profileId: link.patient.profileId,
      status,
      openAlerts,
      adherence30d: denom ? Math.round(((c.confirmed || 0) / denom) * 100) : null,
      lastMissedAt: lastMissed?.scheduledTime || null,
      linkedAt: link.respondedAt,
    });
  }
  const q = String(req.query.q || '').toLowerCase();
  const filtered = q
    ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.email.includes(q) || r.profileId?.toLowerCase().includes(q))
    : rows;
  // Default sort surfaces who needs attention first.
  filtered.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.adherence30d ?? 101) - (b.adherence30d ?? 101));
  res.json({ patients: filtered });
});

router.get('/invites', async (req, res) => {
  const links = await PatientProviderLink.find({ provider: req.user._id, status: { $in: ['pending', 'declined'] } })
    .populate('patient', 'name email profileId')
    .sort({ createdAt: -1 })
    .limit(30)
    .lean();
  res.json({
    invites: links.map((l) => ({
      id: l._id,
      contact: maskContact(l.inviteContact),
      status: l.status,
      createdAt: l.createdAt,
      // Accepted from an account that doesn't hold the invited contact:
      // show who, so the provider can confirm it's the right patient.
      confirm: l.awaitingConfirmation
        ? { name: l.patient?.name, email: l.patient?.email, profileId: l.patient?.profileId }
        : undefined,
    })),
  });
});

router.post(
  '/invites/:linkId/respond',
  validate({ body: Joi.object({ approve: Joi.boolean().required() }) }),
  async (req, res) => {
    const link = await providerConfirmLink(req.user, req.params.linkId, req.valid.body.approve);
    res.json({ status: link.status });
  },
);

router.post(
  '/invites',
  inviteLimiter,
  validate({ body: Joi.object({ contact: Joi.string().trim().required() }) }),
  async (req, res) => {
    const link = await providerInvitePatient(req.user, req.valid.body.contact);
    res.status(201).json({ id: link._id });
  },
);

router.delete('/links/:linkId', async (req, res) => {
  await removeProviderLink(req.user, req.params.linkId);
  res.status(204).end();
});

// ---------- Alert rules ----------

const ruleBody = Joi.object({
  patientId: Joi.string().hex().length(24).allow(null),
  condition: Joi.object({
    type: Joi.string().valid('missed_continuous_hours', 'missed_count_in_days').required(),
    hours: Joi.number().integer().min(1).max(336).when('type', { is: 'missed_continuous_hours', then: Joi.required() }),
    count: Joi.number().integer().min(1).max(100).when('type', { is: 'missed_count_in_days', then: Joi.required() }),
    days: Joi.number().integer().min(1).max(60).when('type', { is: 'missed_count_in_days', then: Joi.required() }),
  }).required(),
  channels: Joi.array().items(Joi.string().valid('in_app', 'sms', 'voice')).min(1).unique().required(),
  active: Joi.boolean().default(true),
});

async function assertLinked(providerId, patientId) {
  if (!patientId) return;
  const ok = await PatientProviderLink.exists({ provider: providerId, patient: patientId, status: 'approved' });
  if (!ok) throw new HttpError(404, 'Patient not found');
}

const ruleJson = (r) => ({
  id: r._id,
  patient: r.patient ? { id: r.patient._id, name: r.patient.name } : null,
  condition: r.condition,
  channels: r.channels,
  active: r.active,
});

router.get('/rules', async (req, res) => {
  const rules = await AlertRule.find({ provider: req.user._id }).populate('patient', 'name').sort({ createdAt: 1 }).lean();
  res.json({ rules: rules.map(ruleJson) });
});

router.post('/rules', validate({ body: ruleBody }), async (req, res) => {
  const { patientId, ...rest } = req.valid.body;
  await assertLinked(req.user._id, patientId);
  const rule = await AlertRule.create({ provider: req.user._id, patient: patientId || null, ...rest });
  res.status(201).json({ rule: ruleJson(await rule.populate('patient', 'name')) });
});

router.put('/rules/:ruleId', validate({ body: ruleBody }), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.ruleId)) throw new HttpError(404, 'Rule not found');
  const { patientId, ...rest } = req.valid.body;
  await assertLinked(req.user._id, patientId);
  const rule = await AlertRule.findOneAndUpdate(
    { _id: req.params.ruleId, provider: req.user._id },
    { $set: { patient: patientId || null, ...rest } },
    { returnDocument: 'after' },
  ).populate('patient', 'name');
  if (!rule) throw new HttpError(404, 'Rule not found');
  res.json({ rule: ruleJson(rule) });
});

router.delete('/rules/:ruleId', async (req, res) => {
  const result = await AlertRule.deleteOne({ _id: req.params.ruleId, provider: req.user._id });
  if (!result.deletedCount) throw new HttpError(404, 'Rule not found');
  res.status(204).end();
});

// ---------- Triggered alerts (in-app) ----------

router.get('/alerts', async (req, res) => {
  const filter = { provider: req.user._id };
  if (req.query.open !== 'false') filter.open = true;
  const alerts = await ProviderAlert.find(filter).populate('patient', 'name').sort({ triggeredAt: -1 }).limit(100).lean();
  res.json({
    alerts: alerts.map((a) => ({
      id: a._id,
      patient: { id: a.patient?._id, name: a.patient?.name },
      summary: a.summary,
      triggeredAt: a.triggeredAt,
      acknowledgedAt: a.acknowledgedAt,
    })),
  });
});

router.post('/alerts/:alertId/acknowledge', async (req, res) => {
  const result = await ProviderAlert.updateOne(
    { _id: req.params.alertId, provider: req.user._id, open: true },
    { $set: { open: false, acknowledgedAt: new Date() } },
  );
  if (!result.modifiedCount) throw new HttpError(404, 'Alert not found');
  res.json({ acknowledged: true });
});

export default router;
