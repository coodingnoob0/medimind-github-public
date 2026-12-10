import express, { Router } from 'express';
import twilio from 'twilio';
import { verifyTwilioSignature } from '../middleware/twilioSignature.js';
import { firstDelivery, applyStatusUpdate, handleInboundSms, handleGather, callAnswered } from '../services/scheduler/inbound.js';
import { NO_KEYPRESS } from '../services/scheduler/messages.js';
import { env } from '../config/env.js';

// Every Twilio route: parse form body, verify the signature, dedup against
// WebhookEvent using Twilio's own SIDs (Twilio redelivers), then act.
const router = Router();
const { VoiceResponse, MessagingResponse } = twilio.twiml;

router.use(express.urlencoded({ extended: false }));
router.use(verifyTwilioSignature);

const twiml = (res, response) => res.type('text/xml').send(response.toString());
const gatherUrl = (logId, n) => `${env.publicBaseUrl}/api/webhooks/twilio/voice/gather?log=${logId}&n=${n}`;

router.post('/sms/inbound', async (req, res) => {
  const reply = new MessagingResponse();
  if (await firstDelivery(`sms_in:${req.body.MessageSid}`, req.body.MessageSid, 'sms_inbound')) {
    const text = await handleInboundSms({ from: req.body.From, body: req.body.Body });
    if (text) reply.message(text);
  }
  twiml(res, reply);
});

router.post('/sms/status', async (req, res) => {
  const { MessageSid: sid, MessageStatus: status, ErrorCode: errorCode } = req.body;
  if (await firstDelivery(`sms_status:${sid}:${status}`, sid, 'sms_status')) {
    await applyStatusUpdate({ sid, status, errorCode });
  }
  res.status(204).end();
});

// Calls are a short keypad menu (services/replies.js): nothing is said
// about medications until the person presses 1. Each question's gather URL
// carries its number, so the same key pressed at two questions isn't
// mistaken for a redelivered webhook.
function speak(response, result, logId) {
  if (!result.gather) {
    response.say(result.say);
    return;
  }
  const gather = response.gather({ numDigits: 1, timeout: 8, action: gatherUrl(logId, result.n) });
  gather.say(result.say);
  response.say(NO_KEYPRESS);
}

router.post('/voice/answer', async (req, res) => {
  const response = new VoiceResponse();
  speak(response, await callAnswered(req.query.log), req.query.log);
  twiml(res, response);
});

router.post('/voice/gather', async (req, res) => {
  const response = new VoiceResponse();
  const { CallSid: sid, Digits: digits } = req.body;
  if (!(await firstDelivery(`voice_gather:${sid}:${req.query.n || 0}:${digits}`, sid, 'voice_gather'))) {
    response.say('Thank you. Goodbye.');
    return twiml(res, response);
  }
  speak(response, await handleGather({ logId: req.query.log, digits }), req.query.log);
  twiml(res, response);
});

router.post('/voice/status', async (req, res) => {
  const { CallSid: sid, CallStatus: status } = req.body;
  if (await firstDelivery(`voice_status:${sid}:${status}`, sid, 'voice_status')) {
    await applyStatusUpdate({ sid, status, errorCode: req.body.ErrorCode });
  }
  res.status(204).end();
});

export default router;
