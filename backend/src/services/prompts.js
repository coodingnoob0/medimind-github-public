import { Prompt } from '../models/index.js';

// Questions sent by text (models/Prompt.js). A reply answers the most
// recent open prompt of its vocabulary that actually went out to that
// phone: not one whose text failed, and not one still waiting in the queue.

const NOT_ARRIVED = ['queued', 'sending', 'failed', 'undelivered', 'canceled'];

// One prompt per outgoing message: a job running twice can't create two.
export async function createPrompt(fields) {
  if (!fields.message) return Prompt.create(fields);
  return Prompt.findOneAndUpdate({ message: fields.message }, { $setOnInsert: fields }, { upsert: true, returnDocument: 'after' });
}

export async function currentPrompt(to, vocabulary, now = new Date()) {
  const open = await Prompt.find({ to, vocabulary, answeredAt: null, closedAt: null, expiresAt: { $gt: now } })
    .sort({ createdAt: -1, _id: -1 })
    .limit(20)
    .populate('message', 'status');
  return open.find((p) => !p.message || !NOT_ARRIVED.includes(p.message.status)) || null;
}

// A newer reminder for the same group replaces the older ones, and any
// answered question about a group closes its reminders.
export async function closeOlderGroupPrompts(prompt, now = new Date()) {
  if (!prompt?.groupKey) return;
  await Prompt.updateMany(
    { groupKey: prompt.groupKey, kind: 'group', _id: { $ne: prompt._id }, answeredAt: null, closedAt: null },
    { $set: { closedAt: now } },
  );
}

// Open one-medication, list and earlier-dose questions to this person:
// a new reminder waits for them (HOLD_MAX), or closes them if critical.
export function openQuestionsFilter(userId, now, since) {
  return {
    user: userId,
    kind: { $in: ['item', 'list', 'late_check'] },
    answeredAt: null,
    closedAt: null,
    expiresAt: { $gt: now },
    ...(since ? { createdAt: { $gt: since } } : {}),
  };
}
