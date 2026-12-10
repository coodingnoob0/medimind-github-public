import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth } from '../middleware/auth.js';
import { Notification } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';

// The signed-in user's own in-app notifications.
const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const [items, unread] = await Promise.all([
    Notification.find({ user: req.user._id, clearedAt: null }).sort({ createdAt: -1 }).limit(50).lean(),
    Notification.countDocuments({ user: req.user._id, readAt: null, clearedAt: null }),
  ]);
  res.json({
    unread,
    items: items.map((n) => ({
      id: n._id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      link: n.link,
      data: n.data,
      createdAt: n.createdAt,
      read: Boolean(n.readAt),
    })),
  });
});

router.post('/read-all', async (req, res) => {
  await Notification.updateMany({ user: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
  res.status(204).end();
});

// Clearing hides a notification for good. It's kept (marked cleared), not
// deleted, so a job re-creating the same notice hits its dedup key instead
// of bringing it back.
router.post('/clear-all', async (req, res) => {
  const now = new Date();
  await Notification.updateMany({ user: req.user._id, clearedAt: null }, { $set: { clearedAt: now } });
  await Notification.updateMany({ user: req.user._id, readAt: null }, { $set: { readAt: now } });
  res.status(204).end();
});

router.post('/:id/clear', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Not found');
  const now = new Date();
  const mine = { _id: req.params.id, user: req.user._id };
  await Notification.updateOne({ ...mine, clearedAt: null }, { $set: { clearedAt: now } });
  await Notification.updateOne({ ...mine, readAt: null }, { $set: { readAt: now } });
  res.status(204).end();
});

router.post('/:id/read', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Not found');
  await Notification.updateOne({ _id: req.params.id, user: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
  res.status(204).end();
});

export default router;
