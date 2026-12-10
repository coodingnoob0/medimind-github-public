import bcrypt from 'bcrypt';
import { User } from '../models/index.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

// Existing users created before Profile IDs / first+last names: saving runs
// the User pre-validate hook, which fills both in.
export async function backfillProfiles() {
  const users = await User.find({ $or: [{ profileId: { $exists: false } }, { firstName: { $exists: false } }] });
  for (const user of users) await user.save();
  if (users.length) logger.info(`Backfilled profile fields on ${users.length} account(s)`);
}

// Creates the admin account from ADMIN_EMAIL / ADMIN_PASSWORD if no admin
// exists yet. The admin's email is pre-verified; they still verify a phone
// through the normal flow if they want SMS.
export async function ensureAdmin() {
  if (!env.admin.email || !env.admin.password) return;
  if (await User.exists({ isAdmin: true })) return;
  const email = env.admin.email.toLowerCase();
  await User.create({
    firstName: 'MediMind',
    lastName: 'Admin',
    email,
    passwordHash: await bcrypt.hash(env.admin.password, 12),
    timezone: 'America/Vancouver',
    isAdmin: true,
    accountStatus: 'active',
    channels: [{ kind: 'email', value: email, verificationStatus: 'verified', verifiedAt: new Date() }],
  });
  logger.info(`Admin account created: ${email}`);
}
