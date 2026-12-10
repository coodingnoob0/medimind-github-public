import { AuditEvent } from '../models/index.js';
import { logger } from '../utils/logger.js';

// Records a change to a patient's record. `by` is an access object from
// requirePatientAccess ({ relation }) plus the acting user, or 'system'.
// Never throws: the audit write must not undo the change it describes.
export async function audit(patientId, by, category, action, summary, details) {
  const system = by === 'system' || !by?.actor;
  try {
    await AuditEvent.create({
      patient: patientId,
      actor: system ? null : by.actor._id || by.actor,
      actorRelation: system ? 'system' : by.relation,
      category,
      action,
      summary,
      details,
    });
  } catch (err) {
    logger.error('Audit write failed', { action, patient: String(patientId), error: err.message });
  }
}

// Shorthand for route handlers.
export const byRequest = (req) => ({ actor: req.user, relation: req.access?.relation || 'self' });
export const bySelf = (user) => ({ actor: user, relation: 'self' });
