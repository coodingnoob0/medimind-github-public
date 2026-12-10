import { Router } from 'express';
import multer from 'multer';
import { requireAuth, requireActive } from '../middleware/auth.js';
import { HttpError } from '../utils/httpError.js';
import { searchDrugs, getDrug } from '../services/dpd.js';
import { transcribe } from '../services/transcribe.js';
import { parseMedicationSpeech } from '../services/voiceEntry.js';
import { voiceLimiter } from '../middleware/rateLimit.js';
import { env } from '../config/env.js';

const router = Router();
router.use(requireAuth, requireActive);

// The app records at most 20 seconds (DESCRIBE_SECONDS in the client), far
// under this; the cap stops anyone sending long audio to a paid API.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });

router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ results: [] });
  res.json({ results: await searchDrugs(q.slice(0, 80)) });
});

router.get('/voice', (_req, res) => {
  res.json({ enabled: Boolean(env.groqApiKey) });
});

// Returns a transcript only. The client runs it through /search and the
// person picks a real DPD result: a raw transcript never becomes a
// medication (sound-alike drug names are a real safety risk).
router.post('/transcribe', voiceLimiter, upload.single('audio'), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'No audio uploaded');
  const text = await transcribe(req.file.buffer, req.file.mimetype, req.file.originalname);
  res.json({ transcript: text, results: text ? await searchDrugs(text) : [] });
});

// "Describe it by voice": the whole sentence becomes form fields (name,
// strength, times, days, supply). The name only drives the search: the
// person picks the real product, and checks every field before saving.
router.post('/describe', voiceLimiter, upload.single('audio'), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'No audio uploaded');
  const transcript = await transcribe(req.file.buffer, req.file.mimetype, req.file.originalname, { mode: 'describe' });
  const parsed = parseMedicationSpeech(transcript);
  res.json({ transcript, ...parsed, results: parsed.fields.name ? await searchDrugs(parsed.fields.name) : [] });
});

router.get('/:drugCode', async (req, res) => {
  const drug = await getDrug(Number(req.params.drugCode));
  if (!drug) throw new HttpError(404, 'Not found');
  res.json({ drug });
});

export default router;
