import { Agenda } from 'agenda';
import { MongoBackend } from '@agendajs/mongo-backend';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { DpdDrug } from '../models/index.js';
import { generateAll } from '../services/scheduler/occurrences.js';
import { processDueOccurrences } from '../services/scheduler/engine.js';
import { processOutbox } from '../services/scheduler/sender.js';
import { runWatchdog } from '../services/scheduler/watchdog.js';
import { notifyUpcomingDoses } from '../services/scheduler/upcoming.js';
import { evaluateProviderRules } from '../services/providerRules.js';
import { syncDpd } from '../services/dpd.js';

// Agenda persists jobs in Mongo, so schedules survive a restart. Each job is
// a thin wrapper: all state lives in our own collections, and every job is
// safe to run twice.

let agenda;

const JOBS = [
  ['generate-occurrences', '15 minutes', () => generateAll()],
  ['process-doses', '20 seconds', () => processDueOccurrences()],
  ['send-messages', '15 seconds', () => processOutbox()],
  ['upcoming-doses', '1 minute', () => notifyUpcomingDoses()],
  ['pipeline-watchdog', '5 minutes', () => runWatchdog()],
  ['provider-rules', '15 minutes', () => evaluateProviderRules()],
  ['dpd-sync', '7 days', () => syncDpd()],
];

export async function startJobs() {
  agenda = new Agenda({
    name: `medimind-${process.pid}`,
    backend: new MongoBackend({ address: env.mongoUri, collection: 'agendaJobs' }),
    processEvery: '5 seconds',
    defaultLockLifetime: 5 * 60 * 1000,
  });

  for (const [name, , fn] of JOBS) {
    agenda.define(name, async () => {
      try {
        await fn();
      } catch (err) {
        logger.error(`Job ${name} failed`, { error: err.message, stack: err.stack });
        throw err;
      }
    }, { concurrency: 1 });
  }

  await agenda.start();
  // The heavy DPD download only runs immediately when the cache is empty;
  // otherwise it waits for its weekly slot.
  const dpdEmpty = !(await DpdDrug.estimatedDocumentCount());
  for (const [name, interval] of JOBS) {
    await agenda.every(interval, name, {}, { skipImmediate: name === 'dpd-sync' && !dpdEmpty });
  }
  logger.info('Background jobs started');
}

export const JOB_NAMES = JOBS.map(([name]) => name);
export const JOB_INTERVALS = Object.fromEntries(JOBS.map(([name, interval]) => [name, interval]));

// Whether this process is running the scheduler (false in tests or with
// JOBS_ENABLED=false).
export const jobsRunning = () => Boolean(agenda);

// Admin "Run now": queues an immediate run of a defined job.
export async function runJobNow(name) {
  if (!agenda) throw Object.assign(new Error('Background jobs are not running in this process'), { status: 409 });
  if (!JOB_NAMES.includes(name)) throw Object.assign(new Error('Unknown job'), { status: 404 });
  await agenda.now(name);
}

export async function stopJobs() {
  if (agenda) await agenda.stop();
}
