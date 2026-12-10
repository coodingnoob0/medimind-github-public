import { DateTime } from 'luxon';
import { DoseOccurrence, Medication, User } from '../../models/index.js';
import { localToUtc } from '../../utils/time.js';
import { HORIZON_HOURS, NEW_DOSE_GRACE, LATE_CONFIRM_WINDOW } from './timing.js';

// Materializes DoseOccurrence rows for the next HORIZON_HOURS. Idempotent:
// occurrenceId is deterministic and unique, so re-running is harmless.

export function occurrenceKey(medicationId, localDate, localTime) {
  return `${medicationId}:${localDate}:${localTime}`;
}

// When the next dose of this medication after the given one is due, or null
// if there's none in the next 8 days.
export function nextDoseAfter(medication, zone, localDate, localTime) {
  const times = [...(medication.schedule?.times || [])].sort();
  const days = medication.schedule?.daysOfWeek || [];
  const end = medication.schedule?.endDate;
  const start = DateTime.fromISO(localDate, { zone });
  for (let i = 0; i <= 8; i += 1) {
    const day = start.plus({ days: i });
    if (days.length && !days.includes(day.weekday % 7)) continue;
    for (const t of times) {
      if (i === 0 && t <= localTime) continue;
      const at = localToUtc(day.toISODate(), t, zone);
      return end && at > end ? null : at;
    }
  }
  return null;
}

// A dose can be confirmed late until 12 h after its time or the next dose
// of the same medication, whichever is first: a "did you take it?" must
// never run into the next dose.
export function lateUntilFor(medication, zone, localDate, localTime, scheduledTime) {
  const flat = new Date(scheduledTime.getTime() + LATE_CONFIRM_WINDOW);
  const next = nextDoseAfter(medication, zone, localDate, localTime);
  return next && next < flat ? next : flat;
}

// graceMs: also create doses whose time passed up to this long ago (used
// when a medication is added or its schedule changes).
export async function generateForMedication(medication, patient, now = new Date(), { graceMs = 0 } = {}) {
  if (medication.status !== 'active' || medication.scheduleType !== 'scheduled') return 0;
  const zone = patient.timezone;
  const times = medication.schedule?.times || [];
  if (!times.length) return 0;
  const days = medication.schedule?.daysOfWeek || [];
  const start = medication.schedule?.startDate;
  const end = medication.schedule?.endDate;
  const horizon = new Date(now.getTime() + HORIZON_HOURS * 3600 * 1000);

  const today = DateTime.fromJSDate(now).setZone(zone).startOf('day');
  const ops = [];
  for (let d = 0; d <= Math.ceil(HORIZON_HOURS / 24); d += 1) {
    const day = today.plus({ days: d });
    // Luxon weekday: 1=Mon..7=Sun; schema: 0=Sun..6=Sat
    if (days.length && !days.includes(day.weekday % 7)) continue;
    const localDate = day.toISODate();
    for (const localTime of times) {
      const scheduledTime = localToUtc(localDate, localTime, zone);
      if (scheduledTime <= new Date(now.getTime() - graceMs) || scheduledTime > horizon) continue;
      if (start && scheduledTime < start) continue;
      if (end && scheduledTime > end) continue;
      ops.push({
        updateOne: {
          filter: { occurrenceId: occurrenceKey(medication.id, localDate, localTime) },
          update: {
            $setOnInsert: {
              patient: medication.patient,
              medication: medication._id,
              urgency: medication.urgency,
              exactTime: Boolean(medication.exactTime),
              lateUntil: lateUntilFor(medication, zone, localDate, localTime, scheduledTime),
              localDate,
              localTime,
              scheduledTime,
              nextActionAt: scheduledTime,
              state: 'scheduled',
            },
          },
          upsert: true,
        },
      });
    }
  }
  if (!ops.length) return 0;
  const result = await DoseOccurrence.bulkWrite(ops, { ordered: false });
  return result.upsertedCount;
}

export async function generateAll(now = new Date()) {
  const meds = await Medication.find({ status: 'active', scheduleType: 'scheduled' });
  const patientIds = [...new Set(meds.map((m) => m.patient.toString()))];
  const patients = new Map(
    (await User.find({ _id: { $in: patientIds }, accountStatus: { $ne: 'disabled' } })).map((p) => [p.id, p]),
  );
  let created = 0;
  for (const med of meds) {
    const patient = patients.get(med.patient.toString());
    if (patient) created += await generateForMedication(med, patient, now);
  }
  return created;
}

// Called when a medication is added, its schedule changes, or it's
// discontinued. Doses that haven't started are removed (they never
// happened), then regenerated from the new schedule. A time that passed
// in the last NEW_DOSE_GRACE still gets today's dose: someone adding a
// medication at 5:48 for 5:46 expects to see it today.
export async function rebuildForMedication(medication, now = new Date()) {
  const cutoff = new Date(now.getTime() - NEW_DOSE_GRACE);
  await DoseOccurrence.deleteMany({ medication: medication._id, state: 'scheduled', scheduledTime: { $gt: cutoff } });
  const patient = await User.findById(medication.patient);
  if (patient) await generateForMedication(medication, patient, now, { graceMs: NEW_DOSE_GRACE });
}

// Patient changed timezone (or the timezone rules changed): recompute every
// future not-yet-started occurrence's UTC time from its wall-clock time.
// The late window moves with it.
export async function retimeForPatient(patient, now = new Date()) {
  const future = await DoseOccurrence.find({ patient: patient._id, state: 'scheduled', scheduledTime: { $gt: now } });
  for (const occ of future) {
    const scheduledTime = localToUtc(occ.localDate, occ.localTime, patient.timezone);
    const shift = scheduledTime - occ.scheduledTime;
    if (!shift) continue;
    await DoseOccurrence.updateOne(
      { _id: occ._id, state: 'scheduled' },
      {
        $set: { scheduledTime, nextActionAt: scheduledTime, ...(occ.lateUntil ? { lateUntil: new Date(occ.lateUntil.getTime() + shift) } : {}) },
        $inc: { version: 1 },
      },
    );
  }
}
