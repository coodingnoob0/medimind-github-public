import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jest } from '@jest/globals';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { clientIp } from '../src/utils/clientIp.js';
import { runWatchdog } from '../src/services/scheduler/watchdog.js';
import { OpsAlert } from '../src/models/index.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

// Single-instance deployment behind Cloudflare Tunnel (technology plan §2, §3.10, §4).
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => {
  jest.restoreAllMocks();
  env.frontendDist = '';
  env.behindCloudflare = false;
  env.publicHealthcheckUrl = '';
  await clearDb();
});

function fakeDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  fs.writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  return dir;
}

describe('Express serves the built React app', () => {
  test('assets are cached long-term, app routes fall back to index.html, the API is untouched', async () => {
    env.frontendDist = fakeDist();
    const app = createApp();

    const asset = await request(app).get('/assets/index-abc123.js').expect(200);
    expect(asset.headers['cache-control']).toMatch(/max-age=31536000.*immutable/);

    for (const route of ['/', '/me/dashboard', '/caretaking/patients/123/reports']) {
      const page = await request(app).get(route).expect(200);
      expect(page.text).toContain('<div id="root">');
      expect(page.headers['cache-control']).toBe('no-cache');
    }

    await request(app).get('/assets/missing.js').expect(404);
    const api = await request(app).get('/api/nope').expect(404);
    expect(api.body).toEqual({ error: 'Not found' });
    expect((await request(app).get('/api/health')).body).toMatchObject({ status: 'ok', db: 'up', dbTls: false });
  });

  test('the security policy allows Google Fonts and nothing else external', async () => {
    env.frontendDist = fakeDist();
    const res = await request(createApp()).get('/');
    const csp = res.headers['content-security-policy'];
    expect(csp).toMatch(/style-src 'self' https:\/\/fonts\.googleapis\.com/);
    expect(csp).toMatch(/font-src 'self' https:\/\/fonts\.gstatic\.com/);
    expect(csp).toMatch(/script-src 'self'/);
  });
});

describe('client IP behind Cloudflare Tunnel', () => {
  const req = (remoteAddress, cf) => ({ socket: { remoteAddress }, ip: remoteAddress, get: (h) => (h === 'cf-connecting-ip' ? cf : undefined) });

  test('uses CF-Connecting-IP only for connections from the local cloudflared', () => {
    env.behindCloudflare = true;
    expect(clientIp(req('127.0.0.1', '203.0.113.9'))).toBe('203.0.113.9');
    expect(clientIp(req('::ffff:127.0.0.1', '203.0.113.9'))).toBe('203.0.113.9');
    // A direct connection can't pick its own rate-limit identity.
    expect(clientIp(req('198.51.100.7', '203.0.113.9'))).toBe('198.51.100.7');
    env.behindCloudflare = false;
    expect(clientIp(req('127.0.0.1', '203.0.113.9'))).toBe('127.0.0.1');
  });
});

describe('watchdog: public route through the tunnel', () => {
  test('alerts the team when the public health URL is unreachable, and stays quiet when it answers', async () => {
    env.publicHealthcheckUrl = 'https://medimap.online/api/health';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect((await runWatchdog()).map(([k]) => k)).not.toContain('tunnel_unreachable');

    fetchSpy.mockRejectedValueOnce(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    expect((await runWatchdog()).map(([k]) => k)).toContain('tunnel_unreachable');
    const alert = await OpsAlert.findOne({ kind: 'tunnel_unreachable' });
    expect(alert.message).toMatch(/medimap\.online.*timed out after 10 s/);

    fetchSpy.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    expect((await runWatchdog()).map(([k]) => k)).toContain('tunnel_unreachable');
  });
});

describe('test tools in production', () => {
  const saved = { isProduction: env.isProduction, testTools: env.testTools };
  afterEach(() => Object.assign(env, saved));

  test('the outbox is off in production unless ENABLE_TEST_TOOLS turned it on, and admin-only when on', async () => {
    const someone = await makeUser();
    const admin = await makeUser({ isAdmin: true, accountTypes: [] });
    env.isProduction = true;

    env.testTools = false;
    const off = createApp();
    await request(off).get('/api/dev/outbox').set(auth(admin.token)).expect(404);
    const me = await request(off).get('/api/me').set(auth(admin.token)).expect(200);
    expect(me.body.contexts.find((c) => c.type === 'admin').testTools).toBe(false);

    env.testTools = true;
    const on = createApp();
    await request(on).get('/api/dev/outbox').expect(401);
    await request(on).get('/api/dev/outbox').set(auth(someone.token)).expect(403);
    await request(on).post('/api/dev/sms').set(auth(someone.token)).send({ from: '+16045550100', body: 'YES' }).expect(403);
    const res = await request(on).get('/api/dev/outbox').set(auth(admin.token)).expect(200);
    expect(res.body.driver).toBe('console');
    const me2 = await request(on).get('/api/me').set(auth(admin.token)).expect(200);
    expect(me2.body.contexts.find((c) => c.type === 'admin').testTools).toBe(true);
  });
});
