import { env } from '../config/env.js';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// The visitor's IP. Behind Cloudflare Tunnel every request reaches Express
// from the local cloudflared, so req.ip would be 127.0.0.1 for everyone and
// one rate limit would be shared by all visitors. Cloudflare puts the real
// address in CF-Connecting-IP; it's trusted only when the connection itself
// comes from this machine, so it can't be forged from outside.
export function clientIp(req) {
  if (env.behindCloudflare && LOOPBACK.has(req.socket?.remoteAddress)) {
    const cf = req.get('cf-connecting-ip');
    if (cf) return cf.trim();
  }
  return req.ip;
}
