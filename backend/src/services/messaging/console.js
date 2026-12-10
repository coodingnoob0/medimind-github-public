// In-memory outbox for the console messaging driver, so a developer can see
// what would have been sent (GET /api/dev/outbox). Lost on restart; the
// MessageLog collection is the durable record.
const outbox = [];
const MAX = 200;

export function recordConsoleMessage(entry) {
  outbox.unshift({ ...entry, at: new Date().toISOString() });
  if (outbox.length > MAX) outbox.length = MAX;
}

export function listConsoleOutbox() {
  return outbox;
}
