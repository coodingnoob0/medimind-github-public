import { Notification, PatientCaretakerLink } from '../models/index.js';
import { logger } from '../utils/logger.js';

// In-app notifications. Never throws: a notification failing must not
// break the action that caused it (a dose confirmation, a send).

// Where a notification about `patientId` should open for `userId`.
export function patientPath(userId, patientId, page = 'dashboard', { provider = false } = {}) {
  if (String(userId) === String(patientId)) return `/me/${page}`;
  return `${provider ? '/provider' : '/caretaking'}/patients/${patientId}/${page}`;
}

export async function notify(userIds, { kind, title, body, link, patient, data, dedupKey }) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean).map(String))];
  for (const user of ids) {
    try {
      await Notification.create({
        user,
        kind,
        title,
        body,
        link: typeof link === 'function' ? link(user) : link,
        patient,
        data,
        dedupKey: dedupKey ? `${dedupKey}:${user}` : undefined,
      });
    } catch (err) {
      if (err.code !== 11000) logger.error('Notification failed', { kind, user, error: err.message });
    }
  }
}

// Every approved caretaker of a patient.
export async function caretakersOf(patientId) {
  const links = await PatientCaretakerLink.find({ patient: patientId, status: 'approved' }).select('caretaker').lean();
  return links.map((l) => l.caretaker).filter(Boolean);
}
