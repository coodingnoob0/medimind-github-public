import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

export async function connectDb(uri) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);
  logger.info('MongoDB connected');
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

// Whether the database connection is encrypted (production: TLS).
export function dbUsesTls() {
  return Boolean(mongoose.connection.getClient?.()?.options?.tls);
}

export function dbState() {
  // 0 disconnected, 1 connected, 2 connecting, 3 disconnecting
  return mongoose.connection.readyState === 1 ? 'up' : 'down';
}
