import { Medication, User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';
import { rebuildForMedication } from './scheduler/occurrences.js';
import { audit } from './audit.js';

// Who may edit which fields of a medication (technology plan FR-03, FR-04,
// FR-05). The UI mirrors this by disabling fields (see editRules in each
// medication's API response).
//
//   identity: name, dpdDrugCode, din, dosageForm
//   dosage:   strength
//   schedule: scheduleType, schedule.*, prnInstructions, exactTime
//   times:    schedule.times, schedule.daysOfWeek (subset of schedule)
//   urgency:  urgency
//   extras:   supply, refillThreshold, notes, textLabel
//
//                               patient-added (source=patient)   provider-prescribed
// linked care provider (any)    everything                        everything
// patient                       everything                        extras only
// caretaker with edit access    everything                        extras only
// caretaker read-only           nothing                           nothing
//
// "Everything" includes discontinuing. A medication a provider prescribed
// is changed by providers; the patient and their caretakers can still
// keep its supply and notes up to date.

const GROUPS = {
  identity: ['name', 'dpdDrugCode', 'din', 'dosageForm'],
  dosage: ['strength'],
  schedule: ['scheduleType', 'schedule', 'prnInstructions', 'exactTime'],
  urgency: ['urgency'],
  extras: ['supply', 'refillThreshold', 'notes', 'textLabel'],
};

const ALL_GROUPS = ['identity', 'dosage', 'schedule', 'times', 'urgency', 'extras'];

// Access depends on the relationship and the medication's source, not on
// which provider prescribed it (FR-04).
export async function editRules(med, access, _userId) {
  const none = { groups: [], canDiscontinue: false, lockedReason: null };
  if (med.status !== 'active') return { ...none, lockedReason: 'This medication was discontinued' };
  const full = { groups: ALL_GROUPS, canDiscontinue: true, lockedReason: null };

  if (access.relation === 'provider') return full;
  if (access.relation !== 'self' && !(access.relation === 'caretaker' && access.editMedications)) {
    return { ...none, lockedReason: 'Read-only access' };
  }
  if (med.source !== 'provider') return full;
  const owner = await User.findById(med.owner).select('name').lean();
  return {
    groups: ['extras'],
    canDiscontinue: false,
    lockedReason: `Prescribed by ${owner?.name || 'a care provider'}. Contact them to request a change; supply and notes can still be updated.`,
  };
}

function scheduleChanged(before, after) {
  return JSON.stringify(before) !== JSON.stringify(after);
}

const FIELD_LABELS = {
  name: 'name',
  dpdDrugCode: 'product',
  din: 'DIN',
  dosageForm: 'form',
  strength: 'strength',
  scheduleType: 'schedule type',
  prnInstructions: 'as-needed instructions',
  urgency: 'urgency',
  supply: 'supply',
  refillThreshold: 'refill reminder',
  notes: 'notes',
  exactTime: 'exact-time reminders',
  textLabel: 'name in texts',
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const wall = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const fmtTimes = (t = []) => t.map(wall).join(', ') || 'none';
const fmtDays = (d = []) => (!d.length || d.length === 7 ? 'every day' : d.map((x) => DAYS[x]).join(', '));

// Human-readable list of what an edit changed, for the activity trail.
function describeChanges(before, after) {
  const out = [];
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const a = JSON.stringify(before[key] ?? null);
    const b = JSON.stringify(after[key] ?? null);
    if (a === b) continue;
    out.push(['strength', 'urgency', 'name'].includes(key) ? `${label} ${before[key] || '—'} → ${after[key] || '—'}` : label);
  }
  const s0 = before.schedule || {};
  const s1 = after.schedule || {};
  if (JSON.stringify(s0.times || []) !== JSON.stringify(s1.times || [])) out.push(`times ${fmtTimes(s0.times)} → ${fmtTimes(s1.times)}`);
  if (JSON.stringify(s0.daysOfWeek || []) !== JSON.stringify(s1.daysOfWeek || [])) out.push(`days ${fmtDays(s0.daysOfWeek)} → ${fmtDays(s1.daysOfWeek)}`);
  return out;
}

const medLabel = (m) => [m.name, m.strength].filter(Boolean).join(' ');

export async function createMedication(access, actor, data) {
  const med = await Medication.create({
    ...data,
    // Critical medications are reminded at their exact time unless the
    // person adding it says otherwise.
    exactTime: data.exactTime ?? data.urgency === 'critical',
    patient: access.patientId,
    source: access.relation === 'provider' ? 'provider' : 'patient',
    owner: actor._id,
  });
  await rebuildForMedication(med);
  await audit(access.patientId, { actor, relation: access.relation }, 'medications', 'medication.added',
    `Added ${medLabel(med)}${med.scheduleType === 'prn' ? ' (as needed)' : ` at ${fmtTimes(med.schedule?.times)}`}`, { medication: med._id });
  return med;
}

export async function updateMedication(med, access, actor, changes) {
  const rules = await editRules(med, access, actor._id);
  if (!rules.groups.length) throw new HttpError(403, rules.lockedReason || 'You cannot edit this medication');

  const allowed = new Set(rules.groups.flatMap((g) => GROUPS[g] || []));
  const onlyTimes = !rules.groups.includes('schedule') && rules.groups.includes('times');
  const timing = (m) => ({ scheduleType: m.scheduleType, schedule: m.toObject().schedule, urgency: m.urgency, exactTime: m.exactTime });
  const before = timing(med);
  const snapshot = med.toObject();

  for (const [key, value] of Object.entries(changes)) {
    if (onlyTimes && key === 'schedule') {
      const extra = Object.keys(value).filter((k) => !['times', 'daysOfWeek'].includes(k));
      if (extra.length) throw new HttpError(403, `You can't change: schedule.${extra.join(', schedule.')}`);
      if (value.times) med.schedule.times = value.times;
      if (value.daysOfWeek) med.schedule.daysOfWeek = value.daysOfWeek;
      continue;
    }
    if (!allowed.has(key)) throw new HttpError(403, `You can't change "${key}" on this medication`);
    if (key === 'supply') {
      med.supply = { ...med.toObject().supply, ...value };
      // Restocked above the threshold: allow the next refill reminder.
      if (med.refillThreshold == null || med.supply.quantityOnHand > med.refillThreshold) med.refillNotifiedAt = undefined;
    } else if (key === 'schedule') {
      med.schedule = { ...med.toObject().schedule, ...value };
    } else {
      med[key] = value;
    }
  }
  if (med.scheduleType === 'scheduled' && !med.schedule?.times?.length) {
    throw new HttpError(400, 'A scheduled medication needs at least one time');
  }
  await med.save();
  const after = timing(med);
  if (scheduleChanged(before, after)) await rebuildForMedication(med);
  const changedFields = describeChanges(snapshot, med.toObject());
  if (changedFields.length) {
    await audit(med.patient, { actor, relation: access.relation }, 'medications', 'medication.updated',
      `Changed ${medLabel(med)}: ${changedFields.join('; ')}`, { medication: med._id });
  }
  return med;
}

export async function discontinueMedication(med, access, actor) {
  const rules = await editRules(med, access, actor._id);
  if (!rules.canDiscontinue) throw new HttpError(403, rules.lockedReason || 'You cannot discontinue this medication');
  med.status = 'discontinued';
  med.discontinuedAt = new Date();
  await med.save();
  await rebuildForMedication(med);
  await audit(med.patient, { actor, relation: access.relation }, 'medications', 'medication.discontinued',
    `Discontinued ${medLabel(med)}`, { medication: med._id });
  return med;
}
