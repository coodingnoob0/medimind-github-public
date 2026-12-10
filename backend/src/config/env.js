import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

// 32-byte key for authenticator-app secrets at rest. MFA_ENCRYPTION_KEY
// (64 hex characters or base64); without it, one derived from the
// refresh-token secret, so changing that secret means authenticator apps
// have to be set up again.
function mfaKeyFrom(value, fallbackSecret) {
  if (value) {
    const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
    if (key.length !== 32) throw new Error('MFA_ENCRYPTION_KEY must be 32 bytes (64 hex characters, or base64)');
    return key;
  }
  return crypto.createHash('sha256').update(`medimind-mfa:${fallbackSecret}`).digest();
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const isTest = nodeEnv === 'test';
const isProduction = nodeEnv === 'production';

const twilio = {
  accountSid: process.env.TWILIO_ACCOUNT_SID || '',
  authToken: process.env.TWILIO_AUTH_TOKEN || '',
  fromNumber: process.env.TWILIO_FROM_NUMBER || '',
  verifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID || '',
};
const hasTwilio = Boolean(twilio.accountSid && twilio.authToken);

// 'console' logs messages to the dev outbox instead of calling Twilio, and
// verification codes go to the log and by email. Refused in production unless
// ALLOW_CONSOLE_DRIVERS=true: a temporary switch for testing a deployment
// before the Twilio account is set up (codes then appear in the server log,
// and nothing reaches a phone).
const messagingDriver = process.env.MESSAGING_DRIVER || (hasTwilio ? 'twilio' : 'console');
const verifyDriver = process.env.VERIFY_DRIVER || (twilio.verifyServiceSid ? 'twilio' : 'console');
const allowConsoleDrivers = process.env.ALLOW_CONSOLE_DRIVERS === 'true';
if (isProduction && !allowConsoleDrivers && (messagingDriver !== 'twilio' || verifyDriver !== 'twilio')) {
  throw new Error('Console messaging/verify drivers are not allowed in production (set the TWILIO_* variables)');
}

// Email goes through Resend's SMTP service (RESEND_API_KEY). SMTP_URL is a
// generic alternative. With neither, mail is only kept in the dev outbox,
// which production refuses: provider setup links and invites need email.
const resendApiKey = process.env.RESEND_API_KEY || '';
const smtpUrl = process.env.SMTP_URL || '';
const mailDriver = resendApiKey ? 'resend' : smtpUrl ? 'smtp' : 'capture';
if (isProduction && mailDriver === 'capture') {
  throw new Error('Email is not configured: set RESEND_API_KEY (and MAIL_FROM on your verified domain)');
}

export const env = {
  nodeEnv,
  isTest,
  isProduction,
  port: Number(process.env.PORT) || 4000,
  mongoUri: isTest ? process.env.MONGO_URI : required('MONGO_URI'),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Where links in emails/SMS point (the frontend).
  appBaseUrl: process.env.APP_BASE_URL || process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Public base URL Twilio calls back to (ngrok in dev).
  publicBaseUrl: process.env.PUBLIC_BASE_URL || 'http://localhost:4000',
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || (isTest ? 'test-access' : required('JWT_ACCESS_SECRET')),
    refreshSecret: process.env.JWT_REFRESH_SECRET || (isTest ? 'test-refresh' : required('JWT_REFRESH_SECRET')),
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS) || 7,
  },
  mfaKey: mfaKeyFrom(process.env.MFA_ENCRYPTION_KEY, process.env.JWT_REFRESH_SECRET || 'test-refresh'),
  twilio,
  messagingDriver,
  verifyDriver,
  mail: {
    driver: mailDriver,
    resendApiKey,
    smtpUrl,
    // Must be an address on a domain verified in Resend.
    from: process.env.MAIL_FROM || 'MediMind <no-reply@medimap.online>',
  },
  // Internal team alerts (pipeline stalls, delivery failures). Never patients.
  opsAlertEmail: process.env.OPS_ALERT_EMAIL || '',
  meili: {
    host: process.env.MEILI_HOST || '',
    apiKey: process.env.MEILI_MASTER_KEY || '',
  },
  groqApiKey: process.env.GROQ_API_KEY || '',
  // Dev-only: shrink every reminder/escalation interval (0.05 = 20x faster)
  // to watch the full ladder in minutes. Ignored in production.
  reminderTimeScale: isProduction ? 1 : Number(process.env.REMINDER_TIME_SCALE) || 1,
  jobsEnabled: process.env.JOBS_ENABLED !== 'false' && !isTest,
  admin: {
    email: process.env.ADMIN_EMAIL || '',
    password: process.env.ADMIN_PASSWORD || '',
  },
  logLevel: process.env.LOG_LEVEL || 'info',
  allowConsoleDrivers,
  // Test tools (/api/dev: the outbox, acting as a phone, running jobs now).
  // Always on outside production. In production only with
  // ENABLE_TEST_TOOLS=true, and only while texts and calls go to the console
  // driver: once Twilio sends for real, the outbox would show real people's
  // codes and "reply as this phone" could confirm their doses.
  testTools: !isProduction || (process.env.ENABLE_TEST_TOOLS === 'true' && messagingDriver === 'console'),
  testToolsRequested: process.env.ENABLE_TEST_TOOLS === 'true',
  // Demo controls (Admin -> Demo controls): skip ahead in a dose's or a
  // caretaker alert's timeline so a demo doesn't wait an hour for a miss.
  // Always on outside production; in production only with
  // ENABLE_DEMO_CONTROLS=true, which works with Twilio on (skips send real
  // texts and calls). Test data only; switch it off after the demo.
  demoControls: !isProduction || process.env.ENABLE_DEMO_CONTROLS === 'true',
  // Built React app (frontend/dist). When set, Express serves it, so
  // Cloudflare Tunnel can point straight at this one process.
  frontendDist: process.env.FRONTEND_DIST || '',
  // Requests arrive through cloudflared on this machine: take the client
  // IP from CF-Connecting-IP (only for connections from localhost).
  behindCloudflare: process.env.BEHIND_CLOUDFLARE === 'true',
  // The public health URL (https://medimind.medimap.online/api/health). The watchdog
  // fetches it to notice a dropped tunnel.
  publicHealthcheckUrl: process.env.PUBLIC_HEALTHCHECK_URL || '',
};
