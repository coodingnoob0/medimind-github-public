import { DoseOccurrence, Medication } from '../../models/index.js';
import { notify } from '../notify.js';
import { planGroups, groupKeyOf } from './grouping.js';
import { UPCOMING_NOTICE, GROUP_WINDOW } from './timing.js';

// In-app "due soon" notices: one per reminder group, shortly before its
// first reminder. Groups are planned with the same function the engine
// uses, so the notice lists exactly what the reminder will. The client
// renders "due in N minutes" from data.at, so the text stays right however
// late the person opens it.
export async function notifyUpcomingDoses(now = new Date()) {
  const soon = await DoseOccurrence.find({
    state: 'scheduled',
    groupKey: null,
    scheduledTime: { $gt: now, $lte: new Date(now.getTime() + UPCOMING_NOTICE + GROUP_WINDOW) },
  }).lean();
  const byPatient = new Map();
  for (const occ of soon) {
    const key = String(occ.patient);
    if (!byPatient.has(key)) byPatient.set(key, []);
    byPatient.get(key).push(occ);
  }
  let sent = 0;
  for (const doses of byPatient.values()) {
    for (const group of planGroups(doses)) {
      const [anchor] = group;
      if (anchor.scheduledTime > new Date(now.getTime() + UPCOMING_NOTICE)) continue;
      const meds = await Medication.find({ _id: { $in: group.map((o) => o.medication) }, status: 'active' }).select('name').lean();
      if (!meds.length) continue;
      await notify(anchor.patient, {
        kind: 'dose_upcoming',
        title: meds.map((m) => m.name).join(', '),
        link: '/me/dashboard',
        patient: anchor.patient,
        data: { at: anchor.scheduledTime, count: meds.length },
        dedupKey: `upcoming:${groupKeyOf(anchor)}`,
      });
      sent += 1;
    }
  }
  return sent;
}
