import twilio from 'twilio';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

// Rejects any webhook whose X-Twilio-Signature doesn't match. The signed
// URL is the public one Twilio called, so build it from PUBLIC_BASE_URL
// rather than trusting the Host header.
export function verifyTwilioSignature(req, res, next) {
  const signature = req.get('x-twilio-signature');
  const url = `${env.publicBaseUrl}${req.originalUrl}`;
  const valid =
    Boolean(signature) &&
    Boolean(env.twilio.authToken) &&
    twilio.validateRequest(env.twilio.authToken, signature, url, req.body || {});

  if (!valid) {
    logger.warn('Rejected Twilio webhook with invalid signature', { path: req.originalUrl, ip: req.ip });
    return res.status(403).send('Forbidden');
  }
  next();
}
