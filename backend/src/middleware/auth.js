import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';

// The access token carries only the user id. Everything about what the
// caller may do is re-read from the database on each request, so
// revocations take effect immediately.
export async function requireAuth(req, _res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Authentication required'));

  let payload;
  try {
    payload = jwt.verify(token, env.jwt.accessSecret);
  } catch {
    return next(new HttpError(401, 'Invalid or expired token'));
  }

  const user = await User.findById(payload.sub);
  if (!user || user.accountStatus === 'disabled') {
    return next(new HttpError(401, 'Account unavailable'));
  }
  req.user = user;
  next();
}

// Everything except verifying your own channels requires a fully verified
// account.
export function requireActive(req, _res, next) {
  if (req.user?.accountStatus !== 'active') {
    return next(new HttpError(403, 'Verify your email and phone first'));
  }
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user?.isAdmin) return next(new HttpError(403, 'Admin only'));
  next();
}

export function requireProvider(req, _res, next) {
  if (!req.user?.isProvider) return next(new HttpError(403, 'Care providers only'));
  next();
}
