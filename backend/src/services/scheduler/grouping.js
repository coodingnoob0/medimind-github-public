import { GROUP_WINDOW } from './timing.js';

// Which doses share one reminder. Used by the engine when a group's first
// reminder is due and by anything that shows reminders ahead of time, so
// what people see matches what is sent.
//
// Starting from the earliest dose (the anchor), a group takes every dose at
// exactly the anchor's time, plus every dose due within GROUP_WINDOW after
// it when neither dose is exactTime. The next dose outside starts the next
// group. Input: doses of ONE patient with { scheduledTime, exactTime }.
export function planGroups(doses) {
  const sorted = [...doses].sort((a, b) => a.scheduledTime - b.scheduledTime || String(a._id).localeCompare(String(b._id)));
  const groups = [];
  const taken = new Set();
  for (const anchor of sorted) {
    if (taken.has(anchor)) continue;
    const group = [anchor];
    taken.add(anchor);
    for (const d of sorted) {
      if (taken.has(d) || d.scheduledTime < anchor.scheduledTime) continue;
      const sameTime = d.scheduledTime.getTime() === anchor.scheduledTime.getTime();
      const close = d.scheduledTime - anchor.scheduledTime <= GROUP_WINDOW && !anchor.exactTime && !d.exactTime;
      if (sameTime || close) {
        group.push(d);
        taken.add(d);
      }
    }
    groups.push(group);
  }
  return groups;
}

export const groupKeyOf = (anchor) => `${anchor.patient}:${anchor.localDate}:${anchor.localTime}`;
