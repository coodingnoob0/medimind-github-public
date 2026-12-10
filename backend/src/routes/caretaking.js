import { Router } from 'express';
import Joi from 'joi';
import { requireAuth, requireActive } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { PatientCaretakerLink, DoseOccurrence } from '../models/index.js';
import { caretakerRequestPatient, respondToCaretakerLink, removeCaretakerLink } from '../services/links.js';
import { maskContact } from '../utils/contact.js';
import { inviteLimiter } from '../middleware/rateLimit.js';

// The caretaker's own side: their patients and their link requests.
const router = Router();
router.use(requireAuth, requireActive);

router.get('/patients', async (req, res) => {
  const links = await PatientCaretakerLink.find({ caretaker: req.user._id, status: 'approved' })
    .populate('patient', 'name timezone profileId')
    .lean();
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const patients = [];
  for (const link of links) {
    if (!link.patient) continue;
    const rows = await DoseOccurrence.aggregate([
      { $match: { patient: link.patient._id, scheduledTime: { $gte: since } } },
      { $group: { _id: '$state', n: { $sum: 1 } } },
    ]);
    const count = Object.fromEntries(rows.map((r) => [r._id, r.n]));
    const denom = (count.confirmed || 0) + (count.missed || 0) + (count.skipped || 0);
    const openEscalation = await DoseOccurrence.exists({
      patient: link.patient._id,
      state: 'missed',
      'escalation.status': { $in: ['active', 'exhausted'] },
    });
    patients.push({
      linkId: link._id,
      patientId: link.patient._id,
      name: link.patient.name,
      profileId: link.patient.profileId,
      timezone: link.patient.timezone,
      accessLevel: link.accessLevel,
      isPrimary: link.isPrimary,
      relationshipLabel: link.relationshipLabel,
      adherence7d: denom ? Math.round(((count.confirmed || 0) / denom) * 100) : null,
      missed7d: count.missed || 0,
      needsAttention: Boolean(openEscalation),
    });
  }
  res.json({ patients });
});

router.get('/requests', async (req, res) => {
  const [outgoing, incoming, waiting] = await Promise.all([
    PatientCaretakerLink.find({ caretaker: req.user._id, initiatedBy: 'caretaker', status: { $in: ['pending', 'declined'] } })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    PatientCaretakerLink.find({ caretaker: req.user._id, initiatedBy: 'patient', status: 'pending', awaitingConfirmation: false })
      .populate('patient', 'name profileId')
      .lean(),
    PatientCaretakerLink.find({ caretaker: req.user._id, status: 'pending', awaitingConfirmation: true })
      .populate('patient', 'name')
      .lean(),
  ]);
  res.json({
    // Only show the contact as typed (masked), never whether it matched an account.
    outgoing: outgoing.map((l) => ({ id: l._id, contact: maskContact(l.inviteContact), status: l.status, createdAt: l.createdAt })),
    incoming: incoming.map((l) => ({ id: l._id, patientName: l.patient?.name, profileId: l.patient?.profileId, createdAt: l.createdAt })),
    // Invites you accepted that the patient still has to confirm.
    waiting: waiting.map((l) => ({ id: l._id, patientName: l.patient?.name, createdAt: l.createdAt })),
  });
});

router.post(
  '/requests',
  inviteLimiter,
  validate({ body: Joi.object({ contact: Joi.string().trim().required() }) }),
  async (req, res) => {
    await caretakerRequestPatient(req.user, req.valid.body.contact);
    if (!req.user.accountTypes.includes('caretaker')) {
      req.user.accountTypes.push('caretaker');
      await req.user.save();
    }
    res.status(201).json({ message: 'Request sent. Nothing is shared until the patient approves.' });
  },
);

router.post(
  '/requests/:linkId/respond',
  validate({ body: Joi.object({ approve: Joi.boolean().required() }) }),
  async (req, res) => {
    const link = await respondToCaretakerLink(req.user, req.params.linkId, req.valid.body.approve);
    res.json({ status: link.status });
  },
);

// Leave a patient's care circle, or cancel an outgoing request.
router.delete('/links/:linkId', async (req, res) => {
  await removeCaretakerLink(req.user, req.params.linkId);
  res.status(204).end();
});

export default router;
