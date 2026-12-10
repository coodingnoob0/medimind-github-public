import { DoseOccurrence, User } from '../../models/index.js';
import { logger } from '../../utils/logger.js';
import { retimeForPatient } from './occurrences.js';

// Doses created before reminder groups existed carried an exact-time
// `slotKey`. Doses already being reminded keep that slot as their group so
// replies and follow-ups carry on after an upgrade; doses not started yet
// are grouped by the engine when they come due. Safe to run on every start.
export async function migrateDoseGroups() {
  const col = DoseOccurrence.collection;
  const started = await col.updateMany(
    { slotKey: { $exists: true }, groupKey: { $exists: false }, state: { $ne: 'scheduled' } },
    [{ $set: { groupKey: '$slotKey', groupTime: '$scheduledTime' } }],
  );
  const cleared = await col.updateMany({ slotKey: { $exists: true } }, { $unset: { slotKey: '' } });
  if (cleared.modifiedCount) {
    logger.info('Migrated doses to reminder groups', { grouped: started.modifiedCount, cleared: cleared.modifiedCount });
  }
}

// Future doses are stored with their UTC time, computed from the patient's
// wall-clock time and the timezone rules of the Node.js that created them.
// When the rules change (Node 24 has British Columbia staying on UTC-7 from
// November 2026), doses created earlier would fire an hour off. Recompute
// them on every start; doses already correct are left alone.
export async function retimeFutureDoses(now = new Date()) {
  const patientIds = await DoseOccurrence.distinct('patient', { state: 'scheduled', scheduledTime: { $gt: now } });
  const patients = await User.find({ _id: { $in: patientIds } }).select('timezone');
  for (const patient of patients) await retimeForPatient(patient, now);
}
