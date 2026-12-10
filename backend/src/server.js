import { env } from './config/env.js';
import { connectDb, disconnectDb } from './config/db.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';
import { ensureAdmin, backfillProfiles } from './services/seed.js';
import { startJobs, stopJobs } from './jobs/agenda.js';
import { verifyMailTransport } from './services/mailer.js';
import { migrateDoseGroups, retimeFutureDoses } from './services/scheduler/migrate.js';

async function main() {
  await connectDb(env.mongoUri);
  await backfillProfiles();
  await migrateDoseGroups();
  await retimeFutureDoses();
  await ensureAdmin();
  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info(`API listening on :${env.port} (messaging: ${env.messagingDriver}, verify: ${env.verifyDriver})`);
    if (env.isProduction && env.messagingDriver === 'console') {
      logger.warn('ALLOW_CONSOLE_DRIVERS is on: no texts or calls are sent and verification codes go to this log. Pre-Twilio testing only.');
    }
    if (env.isProduction && env.testTools) {
      logger.warn('ENABLE_TEST_TOOLS is on: admins can open the test outbox (every verification code) and act as any phone. Test data only.');
    } else if (env.isProduction && env.testToolsRequested) {
      logger.warn('ENABLE_TEST_TOOLS ignored: messages go through Twilio, so the test outbox stays off. Remove the setting.');
    }
  });
  if (env.jobsEnabled) await startJobs();
  verifyMailTransport();

  const shutdown = async (signal) => {
    logger.info(`${signal} received, shutting down`);
    server.close();
    await stopJobs();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error('Failed to start', { error: err.message, stack: err.stack });
  process.exit(1);
});
