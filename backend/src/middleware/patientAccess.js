import mongoose from 'mongoose';
import { PatientCaretakerLink, PatientProviderLink, AccessLog } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';

// Resolves the caller's relationship to :patientId from the database on
// every request (never from the token or the client), then sets req.access.
//
// Capabilities:
//   view            - read the patient's data
//   confirmDoses    - mark doses taken/skipped
//   editSchedule    - adjust reminder times (field rules in services/medications.js)
//   editMedications - add/change/discontinue medications (still subject to
//                     each medication's source/owner rule)
//   editContact     - add/verify the patient's contact methods
//   managePrefs     - quiet hours, channel opt-ins (patient only: providers
//                     can't override these)
//   manageLinks     - caretaker/provider management
const CAPABILITIES = {
  self: {
    view: true, confirmDoses: true, editSchedule: true, editMedications: true,
    editContact: true, managePrefs: true, manageLinks: true,
  },
  provider: {
    view: true, confirmDoses: false, editSchedule: true, editMedications: true,
    editContact: false, managePrefs: false, manageLinks: false,
  },
  caretaker_edit: {
    view: true, confirmDoses: true, editSchedule: true, editMedications: true,
    editContact: true, managePrefs: false, manageLinks: false,
  },
  caretaker_read_only: {
    view: true, confirmDoses: false, editSchedule: false, editMedications: false,
    editContact: false, managePrefs: false, manageLinks: false,
  },
};

async function resolveRelation(userId, patientId) {
  if (userId.equals(patientId)) return { relation: 'self', caps: CAPABILITIES.self };

  const providerLink = await PatientProviderLink.exists({
    patient: patientId,
    provider: userId,
    status: 'approved',
  });
  if (providerLink) return { relation: 'provider', caps: CAPABILITIES.provider };

  const caretakerLink = await PatientCaretakerLink.findOne({
    patient: patientId,
    caretaker: userId,
    status: 'approved',
  }).lean();
  if (caretakerLink) {
    return { relation: 'caretaker', caps: CAPABILITIES[`caretaker_${caretakerLink.accessLevel}`] };
  }
  return null;
}

export { resolveRelation };

export function requirePatientAccess(capability = 'view') {
  return async (req, _res, next) => {
    const { patientId } = req.params;
    if (!mongoose.isValidObjectId(patientId)) return next(new HttpError(404, 'Not found'));
    const pid = new mongoose.Types.ObjectId(patientId);

    const resolved = await resolveRelation(req.user._id, pid);
    // 404 rather than 403 so the response doesn't confirm the patient exists.
    if (!resolved) return next(new HttpError(404, 'Not found'));
    if (!resolved.caps[capability]) return next(new HttpError(403, 'Insufficient access'));

    req.access = { patientId: pid, relation: resolved.relation, ...resolved.caps };

    await AccessLog.create({
      actor: req.user._id,
      patient: pid,
      relation: resolved.relation,
      method: req.method,
      path: req.originalUrl,
    });
    next();
  };
}
