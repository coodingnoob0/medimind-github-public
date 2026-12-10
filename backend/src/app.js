import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import healthRoutes from './routes/health.js';
import authRoutes from './routes/auth.js';
import meRoutes from './routes/me.js';
import providerRequestRoutes from './routes/providerRequests.js';
import webhookRoutes from './routes/webhooks.js';
import patientRoutes from './routes/patients.js';
import caretakingRoutes from './routes/caretaking.js';
import providerRoutes from './routes/provider.js';
import inviteRoutes from './routes/invites.js';
import drugRoutes from './routes/drugs.js';
import devRoutes from './routes/dev.js';
import notificationRoutes from './routes/notifications.js';
import adminRoutes from './routes/admin.js';

export function createApp() {
  const app = express();

  // Behind Nginx in production; needed for correct client IPs.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          // Google Fonts stylesheet + font files; everything else is same-origin.
          'style-src': ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
          'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
          'upgrade-insecure-requests': env.publicBaseUrl.startsWith('https://') ? [] : null,
        },
      },
    }),
  );
  app.use(cors({ origin: env.clientOrigin, credentials: true }));
  app.use(cookieParser());
  if (!env.isTest) {
    app.use(morgan('combined', { stream: { write: (line) => logger.http(line.trim()) } }));
  }

  // Twilio posts form-encoded bodies; mount before JSON so the webhook
  // router controls its own parsing and signature check.
  app.use('/api/webhooks/twilio', webhookRoutes);

  app.use(express.json({ limit: '100kb' }));

  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/me', meRoutes);
  app.use('/api/provider-requests', providerRequestRoutes);
  app.use('/api/patients', patientRoutes);
  app.use('/api/caretaking', caretakingRoutes);
  app.use('/api/provider', providerRoutes);
  app.use('/api/invites', inviteRoutes);
  app.use('/api/drugs', drugRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/admin', adminRoutes);
  if (env.testTools) app.use('/api/dev', devRoutes);

  // The built React app (production): hashed assets cached for a year,
  // index.html never cached, and any non-API path falls back to it so
  // in-app links like /me/dashboard load directly.
  if (env.frontendDist && fs.existsSync(path.join(env.frontendDist, 'index.html'))) {
    const dist = path.resolve(env.frontendDist);
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
