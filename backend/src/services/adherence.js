import { DateTime } from 'luxon';
import mongoose from 'mongoose';
import { DoseOccurrence, Medication } from '../models/index.js';

// Adherence = confirmed / (confirmed + missed + skipped). delivery_failed
// and cancelled doses are excluded: a reminder that never arrived is a
// system fault, not the patient's miss. On time = confirmed and not late.

const COUNTED = ['confirmed', 'missed', 'skipped', 'delivery_failed'];

export async function adherenceReport(patientId, { from, to, zone }) {
  const pid = new mongoose.Types.ObjectId(String(patientId));
  const rows = await DoseOccurrence.find({
    patient: pid,
    state: { $in: COUNTED },
    scheduledTime: { $gte: from, $lt: to },
  })
    .select('medication localDate state late scheduledTime confirmedAt')
    .lean();

  const byDay = new Map();
  const byMed = new Map();
  const totals = { confirmed: 0, onTime: 0, late: 0, missed: 0, skipped: 0, deliveryFailed: 0 };
  const bump = (t, r) => {
    if (r.state === 'confirmed') {
      t.confirmed += 1;
      if (r.late) t.late += 1;
      else t.onTime += 1;
    } else if (r.state === 'missed') t.missed += 1;
    else if (r.state === 'skipped') t.skipped += 1;
    else t.deliveryFailed += 1;
  };
  const blank = () => ({ confirmed: 0, onTime: 0, late: 0, missed: 0, skipped: 0, deliveryFailed: 0 });

  for (const r of rows) {
    bump(totals, r);
    // Days are the patient's local days (the dose's own localDate).
    if (!byDay.has(r.localDate)) byDay.set(r.localDate, blank());
    bump(byDay.get(r.localDate), r);
    const key = r.medication.toString();
    if (!byMed.has(key)) byMed.set(key, blank());
    bump(byMed.get(key), r);
  }

  const meds = await Medication.find({ _id: { $in: [...byMed.keys()] } }).select('name strength').lean();
  const rate = (t) => {
    const denom = t.confirmed + t.missed + t.skipped;
    return denom ? Math.round((t.confirmed / denom) * 1000) / 10 : null;
  };

  // Fill every day in range so the chart has no gaps.
  const days = [];
  let cursor = DateTime.fromJSDate(from).setZone(zone).startOf('day');
  const end = DateTime.fromJSDate(to).setZone(zone);
  while (cursor < end) {
    const key = cursor.toISODate();
    const t = byDay.get(key) || blank();
    days.push({ date: key, ...t, rate: rate(t) });
    cursor = cursor.plus({ days: 1 });
  }

  return {
    totals: { ...totals, rate: rate(totals) },
    days,
    medications: meds.map((m) => {
      const t = byMed.get(m._id.toString());
      return { id: m._id, name: m.name, strength: m.strength, ...t, rate: rate(t) };
    }),
  };
}

// Detailed rows for export.
export async function doseHistory(patientId, { from, to }) {
  return DoseOccurrence.find({
    patient: patientId,
    state: { $in: COUNTED },
    scheduledTime: { $gte: from, $lt: to },
  })
    .populate('medication', 'name strength')
    .sort({ scheduledTime: 1 })
    .lean();
}
