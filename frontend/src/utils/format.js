// All API timestamps are UTC. They're formatted in the VIEWER's own
// timezone (their account setting, not the browser), with the zone shown,
// so a caretaker in another province never misreads a dose time.

const fmt = (opts) => (date, zone) =>
  date ? new Intl.DateTimeFormat('en-US', { timeZone: zone, ...opts }).format(new Date(date)) : '';

export const formatTime = fmt({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
export const formatTimeShort = fmt({ hour: 'numeric', minute: '2-digit' });
export const formatDate = fmt({ weekday: 'short', month: 'short', day: 'numeric' });
export const formatDateTime = fmt({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// "08:00" -> "8:00 AM" (a wall-clock time in the patient's zone)
export function wallClock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function scheduleSummary(med) {
  if (med.scheduleType === 'prn') return med.prnInstructions ? `As needed for ${med.prnInstructions}` : 'As needed';
  const times = (med.schedule?.times || []).map(wallClock).join(', ');
  const days = med.schedule?.daysOfWeek || [];
  const when = !days.length || days.length === 7 ? 'daily' : days.map((d) => DAYS[d]).join(', ');
  return `${times} ${when}`;
}

export const DAY_LABELS = DAYS;

export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const CANADIAN_ZONES = [
  'America/Vancouver',
  'America/Edmonton',
  'America/Regina',
  'America/Winnipeg',
  'America/Toronto',
  'America/Halifax',
  'America/St_Johns',
  'America/Whitehorse',
];

// "in 12 min", "now", "5 min ago", "3 h ago", "yesterday", "Sep 28"
export function relativeTime(date, now = Date.now()) {
  const diff = new Date(date).getTime() - now;
  const mins = Math.round(Math.abs(diff) / 60000);
  const future = diff > 0;
  if (mins < 1) return 'now';
  if (mins < 60) return future ? `in ${mins} min` : `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return future ? `in ${hours} h` : `${hours} h ago`;
  if (!future && hours < 48) return 'yesterday';
  return new Date(date).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
}
