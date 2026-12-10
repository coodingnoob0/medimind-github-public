import request from 'supertest';
import { createApp } from '../src/app.js';
import { startDb, stopDb } from './setup.js';

const app = createApp();

beforeAll(startDb);
afterAll(stopDb);

test('GET /api/health reports db up', async () => {
  const res = await request(app).get('/api/health');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ status: 'ok', db: 'up', dbTls: false });
});

test('unknown route returns 404 JSON', async () => {
  const res = await request(app).get('/api/nope');
  expect(res.status).toBe(404);
});
