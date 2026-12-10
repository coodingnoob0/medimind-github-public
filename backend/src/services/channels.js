import { verify } from './verify/index.js';
import { claimInvitesForContact } from './links.js';
import { HttpError } from '../utils/httpError.js';
import { normalizeEmail, normalizePhone } from '../utils/contact.js';
import { User } from '../models/index.js';

export function normalizeChannel(kind, value) {
  const normalized = kind === 'email' ? normalizeEmail(value) : normalizePhone(value);
  if (!normalized) throw new HttpError(400, kind === 'email' ? 'Invalid email' : 'Invalid phone number');
  return normalized;
}

// Every account except a care provider's has exactly one phone number.
// Adding a phone there starts a change of number: the new number stays
// pending (receives nothing) until it's verified, and only then replaces
// the old one, so reminders never stop in between.
export const singlePhone = (user) => !user.isProvider;

// A verified phone can only belong to one account: it's how inbound SMS
// replies are matched to a person. Checked before an account is created,
// before a number is added or sent a code, and again when it's verified.
export const PHONE_TAKEN = 'That phone number is already used by another MediMind account. Use a different number, or log in to that account.';

export async function assertPhoneAvailable(value, userId) {
  const taken = await User.exists({
    ...(userId ? { _id: { $ne: userId } } : {}),
    channels: { $elemMatch: { kind: 'phone', value, verificationStatus: 'verified' } },
  });
  if (taken) throw new HttpError(409, PHONE_TAKEN);
}

export async function addChannel(user, kind, rawValue) {
  const value = normalizeChannel(kind, rawValue);
  if (kind === 'phone') await assertPhoneAvailable(value, user._id);
  if (user.channels.some((c) => c.kind === kind && c.value === value)) {
    throw new HttpError(409, 'That contact method is already on this account');
  }
  if (kind === 'phone' && singlePhone(user)) {
    // Starting over replaces any earlier change of number not yet verified.
    for (const old of user.channels.filter((c) => c.kind === 'phone' && c.verificationStatus !== 'verified')) {
      user.channels.pull(old._id);
    }
  }
  if (user.channels.length >= 6) throw new HttpError(400, 'Maximum of 6 contact methods');
  user.channels.push({ kind, value });
  return user.channels[user.channels.length - 1];
}

// The only verified phone can't be removed: change it instead.
export function assertRemovable(user, channel) {
  if (channel.kind === 'email' && channel.value === user.email) {
    throw new HttpError(400, "Your login email can't be removed");
  }
  const verifiedPhones = user.channels.filter((c) => c.kind === 'phone' && c.verificationStatus === 'verified');
  if (channel.kind === 'phone' && channel.verificationStatus === 'verified' && verifiedPhones.length === 1) {
    throw new HttpError(400, 'You need a verified phone number. To change it, add the new number; this one is removed once the new one is verified.');
  }
}

function findChannel(user, channelId) {
  const channel = user.channels.id(channelId);
  if (!channel) throw new HttpError(404, 'Contact method not found');
  return channel;
}

export async function sendChannelCode(user, channelId, via) {
  const channel = findChannel(user, channelId);
  if (channel.verificationStatus === 'verified') throw new HttpError(409, 'Already verified');
  if (channel.kind === 'phone') await assertPhoneAvailable(channel.value, user._id);
  await verify.send({ kind: channel.kind, value: channel.value, via });
}

// Returns { channel, replaced }, where replaced is the old number a change
// of number removed (if any).
export async function checkChannelCode(user, channelId, code) {
  const channel = findChannel(user, channelId);
  if (channel.verificationStatus === 'verified') return { channel, replaced: null };
  const ok = await verify.check({ value: channel.value, code });
  if (!ok) throw new HttpError(400, 'Incorrect or expired code');

  // Checked again here: another account may have verified it meanwhile.
  if (channel.kind === 'phone') await assertPhoneAvailable(channel.value, user._id);

  channel.verificationStatus = 'verified';
  channel.verifiedAt = new Date();

  // Completing a change of number: the new phone takes over the old one's
  // settings, and the old one is removed.
  let replaced = null;
  if (channel.kind === 'phone' && singlePhone(user)) {
    const others = user.channels.filter((c) => c.kind === 'phone' && !c._id.equals(channel._id));
    const previous = others.find((c) => c.verificationStatus === 'verified');
    if (previous) {
      channel.useForReminders = previous.useForReminders;
      channel.useForEscalationSms = previous.useForEscalationSms;
      channel.useForEscalationVoice = previous.useForEscalationVoice;
      replaced = previous.value;
    }
    for (const old of others) user.channels.pull(old._id);
  }

  refreshAccountStatus(user);
  await user.save();
  await claimInvitesForContact(user, channel.kind, channel.value);
  return { channel, replaced };
}

// An account becomes active once its email and at least one phone are verified.
export function refreshAccountStatus(user) {
  if (user.accountStatus !== 'pending_verification') return;
  const emailOk = user.channels.some((c) => c.kind === 'email' && c.value === user.email && c.verificationStatus === 'verified');
  const phoneOk = user.channels.some((c) => c.kind === 'phone' && c.verificationStatus === 'verified');
  if (emailOk && phoneOk) user.accountStatus = 'active';
}
