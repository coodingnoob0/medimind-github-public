import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export const REFRESH_COOKIE = 'mm_refresh';

export function signAccessToken(user) {
  return jwt.sign({ sub: user.id }, env.jwt.accessSecret, { expiresIn: env.jwt.accessTtl });
}

// tokenVersion lets logout-everywhere / password change kill every
// outstanding refresh token at once.
export function signRefreshToken(user) {
  return jwt.sign({ sub: user.id, v: user.tokenVersion }, env.jwt.refreshSecret, {
    expiresIn: `${env.jwt.refreshTtlDays}d`,
  });
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, env.jwt.refreshSecret);
}

export function setRefreshCookie(res, user) {
  res.cookie(REFRESH_COOKIE, signRefreshToken(user), {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: env.jwt.refreshTtlDays * 24 * 60 * 60 * 1000,
  });
}

export function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
}

export function issueSession(res, user) {
  setRefreshCookie(res, user);
  return { accessToken: signAccessToken(user), user: user.toSafeJSON() };
}
