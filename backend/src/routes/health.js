import { Router } from 'express';
import { dbState, dbUsesTls } from '../config/db.js';

const router = Router();

router.get('/', (_req, res) => {
  const db = dbState();
  res.status(db === 'up' ? 200 : 503).json({ status: db === 'up' ? 'ok' : 'degraded', db, dbTls: dbUsesTls() });
});

export default router;
