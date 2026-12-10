import { DateTime } from 'luxon';

// All timing math happens in UTC; these helpers are the only place local
// wall-clock time is converted.

// Wall-clock date + time in `zone` -> UTC Date. Recomputed every time it's
// needed (never cached) so DST changes can't shift a reminder. Times that
// don't exist (spring-forward gap) move forward; ambiguous fall-back times
// use the first occurrence.
export function localToUtc(localDate, localTime, zone) {
  return DateTime.fromISO(`${localDate}T${localTime}`, { zone }).toUTC().toJSDate();
}

export function nowIn(zone) {
  return DateTime.now().setZone(zone);
}

// "8:00 AM PDT" in the viewer's own timezone.
export function formatTime(date, zone) {
  return DateTime.fromJSDate(date).setZone(zone).toFormat('h:mm a ZZZZ');
}

export function formatDateTime(date, zone) {
  return DateTime.fromJSDate(date).setZone(zone).toFormat('ccc LLL d, h:mm a ZZZZ');
}

// Quiet hours are interpreted in the recipient's own timezone and may wrap
// midnight (22:00-07:00). Returns the Date quiet hours end, or null if
// `at` is outside quiet hours.
export function quietHoursEnd(at, quietHours, zone) {
  if (!quietHours?.start || !quietHours?.end) return null;
  const local = DateTime.fromJSDate(at).setZone(zone);
  const minutes = local.hour * 60 + local.minute;
  const toMin = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const start = toMin(quietHours.start);
  const end = toMin(quietHours.end);
  if (start === end) return null;
  const inside = start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  if (!inside) return null;
  const [eh, em] = quietHours.end.split(':').map(Number);
  let endAt = local.set({ hour: eh, minute: em, second: 0, millisecond: 0 });
  if (endAt <= local) endAt = endAt.plus({ days: 1 });
  return endAt.toUTC().toJSDate();
}
