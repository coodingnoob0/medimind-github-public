import { Router } from 'express';
import { requireAuth, requireActive } from '../middleware/auth.js';
import { describeInvite, acceptInvite } from '../services/links.js';

// Invite links from email/SMS: /invite/:kind/:token in the frontend.
const router = Router();

router.get('/:kind/:token', async (req, res) => {
  res.json(await describeInvite(req.params.kind, req.params.token));
});

router.post('/:kind/:token/accept', requireAuth, requireActive, async (req, res) => {
  const link = await acceptInvite(req.user, req.params.kind, req.params.token);
  res.json({ linkId: link.id, status: link.status, awaitingConfirmation: link.awaitingConfirmation });
});

export default router;
