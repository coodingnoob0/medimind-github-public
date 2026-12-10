import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env.js';
import { clientIp } from '../utils/clientIp.js';

// RATE_LIMIT_MULTIPLIER loosens limits in dev/e2e (everything arrives from
// one proxy IP there). Always 1 in production.
const multiplier = env.isProduction ? 1 : Number(process.env.RATE_LIMIT_MULTIPLIER) || 1;

const make = (windowMinutes, limit, { perUser = false } = {}) =>
  rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit: limit * multiplier,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => env.isTest,
    // Code sends are limited per account when logged in, else per IP.
    keyGenerator: (req) => (perUser && req.user ? `user:${req.user.id}` : ipKeyGenerator(clientIp(req))),
    message: { error: 'Too many requests, try again later' },
  });

export const authLimiter = make(15, 30);
export const codeLimiter = make(10, 8, { perUser: true });
export const publicFormLimiter = make(60, 10);
// Invites can text or email any contact: cap how many one account sends.
export const inviteLimiter = make(60, 20, { perUser: true });
// Speech-to-text is paid per request: cap it per account.
export const voiceLimiter = make(60, 30, { perUser: true });
