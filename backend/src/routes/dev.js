import { Router } from 'express';
import Joi from 'joi';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { MessageLog, OpsAlert } from '../models/index.js';
import { listConsoleOutbox } from '../services/messaging/console.js';
import { capturedMail } from '../services/mailer.js';
import { handleInboundSms, handleGather, callAnswered, applyStatusUpdate } from '../services/scheduler/inbound.js';
import { generateAll } from '../services/scheduler/occurrences.js';
import { processDueOccurrences } from '../services/scheduler/engine.js';
import { processOutbox } from '../services/scheduler/sender.js';
import { runWatchdog } from '../services/scheduler/watchdog.js';
import { notifyUpcomingDoses } from '../services/scheduler/upcoming.js';
import { evaluateProviderRules } from '../services/providerRules.js';
import { syncDpd } from '../services/dpd.js';
import { env } from '../config/env.js';

// Development and pre-Twilio test tools. Mounted in production only with
// ENABLE_TEST_TOOLS=true while messaging uses the console driver (env.js),
// and admin-only everywhere: the outbox holds every user's messages
// and verification codes, and /sms can reply as anyone's phone.
// Lets you see what would have been texted/called and act as the phone:
// reply to an SMS, press a key on a call, or fail a delivery.
const router = Router();
router.use(requireAuth, requireAdmin);

router.get('/outbox', async (_req, res) => {
  const messages = await MessageLog.find().sort({ createdAt: -1 }).limit(100).lean();
  const ops = await OpsAlert.find().sort({ createdAt: -1 }).limit(20).lean();
  res.json({
    driver: env.messagingDriver,
    mailDriver: env.mail.driver,
    // Email kept instead of sent (test addresses, or no RESEND_API_KEY).
    emails: capturedMail().slice(0, 50),
    timeScale: env.reminderTimeScale,
    messages: messages.map((m) => ({
      id: m._id,
      kind: m.kind,
      tier: m.tier,
      channel: m.channel,
      to: m.to,
      body: m.body,
      gather: m.gather,
      callStep: m.call?.step,
      status: m.status,
      attempts: m.attempts,
      errorCode: m.errorCode,
      createdAt: m.createdAt,
    })),
    // Verification codes (console verify driver) aren't MessageLogs.
    verificationCodes: listConsoleOutbox().filter((m) => /verification code/.test(m.body)).slice(0, 20),
    opsAlerts: ops.map((o) => ({ kind: o.kind, message: o.message, at: o.createdAt })),
  });
});

router.post(
  '/sms',
  validate({ body: Joi.object({ from: Joi.string().required(), body: Joi.string().allow('').required() }) }),
  async (req, res) => {
    res.json({ reply: await handleInboundSms(req.valid.body) });
  },
);

// Act as the phone on a call: "answer" hears the opening line, then each
// key press gets the next thing the call would say.
router.post('/voice/:logId/answer', async (req, res) => {
  const r = await callAnswered(req.params.logId);
  res.json({ reply: r.say, expectsKey: r.gather });
});

router.post(
  '/voice/:logId',
  validate({ body: Joi.object({ digits: Joi.string().pattern(/^\d$/).required() }) }),
  async (req, res) => {
    const r = await handleGather({ logId: req.params.logId, digits: req.valid.body.digits });
    res.json({ reply: r.say, expectsKey: r.gather });
  },
);

router.post(
  '/messages/:logId/status',
  validate({
    body: Joi.object({
      status: Joi.string().valid('delivered', 'undelivered', 'failed', 'completed', 'no-answer', 'busy').required(),
      errorCode: Joi.string().allow(''),
    }),
  }),
  async (req, res) => {
    const log = await MessageLog.findById(req.params.logId);
    if (!log?.twilioSid) return res.status(409).json({ error: 'Message not sent yet' });
    await applyStatusUpdate({ sid: log.twilioSid, ...req.valid.body, source: 'simulator' });
    res.json({ ok: true });
  },
);

// Run every job once, now, instead of waiting for Agenda.
router.post('/tick', async (_req, res) => {
  const generated = await generateAll();
  const upcoming = await notifyUpcomingDoses();
  const advanced = await processDueOccurrences();
  const sent = await processOutbox();
  const alerts = await evaluateProviderRules();
  const problems = await runWatchdog();
  res.json({ generated, upcoming, advanced, sent, providerAlerts: alerts, watchdog: problems.map(([k]) => k) });
});

router.post('/dpd-sync', async (_req, res) => {
  syncDpd().catch(() => {});
  res.status(202).json({ started: true });
});

export default router;
