import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { User } from '../src/models/index.js';

let mongod;

export async function startDb() {
  // Match the mongo:7 replica set used in docker-compose (transactions).
  mongod = await MongoMemoryReplSet.create({ binary: { version: '7.0.14' }, replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
  await mongoose.connection.syncIndexes();
}

export async function stopDb() {
  await mongoose.disconnect();
  await mongod?.stop();
}

export async function clearDb() {
  const { collections } = mongoose.connection;
  await Promise.all(Object.values(collections).map((c) => c.deleteMany({})));
}

let counter = 0;

// An active, fully verified user with one phone. Options:
//   phone: false for no phone; tz; name; extra fields via overrides
export async function makeUser(overrides = {}, { phone = true, voice = false } = {}) {
  counter += 1;
  const email = overrides.email || `user${counter}@example.test`;
  const channels = [{ kind: 'email', value: email, verificationStatus: 'verified' }];
  if (phone) {
    channels.push({
      kind: 'phone',
      value: typeof phone === 'string' ? phone : `+1604555${String(1000 + counter).slice(-4)}`,
      verificationStatus: 'verified',
      useForEscalationVoice: voice,
    });
  }
  const user = await User.create({
    firstName: 'Test',
    lastName: `User${counter}`,
    email,
    timezone: 'America/Vancouver',
    accountStatus: 'active',
    accountTypes: ['patient'],
    channels,
    ...overrides,
  });
  return { user, token: tokenFor(user), phone: user.channels.find((c) => c.kind === 'phone')?.value };
}

export function tokenFor(user) {
  return jwt.sign({ sub: user.id }, process.env.JWT_ACCESS_SECRET || 'test-access', { expiresIn: '15m' });
}

export const auth = (token) => ({ Authorization: `Bearer ${token}` });
