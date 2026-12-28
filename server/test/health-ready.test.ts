import { createServer, type Server, type Socket } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { loadConfig } from '../src/config';
import { createApp } from '../src/main';
import { testEnv } from './helpers/env';

let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

// Accepts connections and never answers: a storage server that hangs.
let silent: Server;
const sockets: Socket[] = [];
let silentPort = 0;
beforeAll(async () => {
  silent = createServer((s) => sockets.push(s));
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
  silentPort = (silent.address() as { port: number }).port;
});
afterAll(async () => {
  sockets.forEach((s) => s.destroy());
  await new Promise((r) => silent.close(r));
});

test('GET /health/ready is 200 when the database and storage answer', async () => {
  app = await createApp(loadConfig(testEnv()), { patchWorker: false });
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ready' });
});

test('storage unreachable → 503 naming storage only', async () => {
  app = await createApp(loadConfig({ ...testEnv(), S3_ENDPOINT: 'http://127.0.0.1:1' }), {
    patchWorker: false,
  });
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(503);
  expect(res.json()).toEqual({ status: 'not_ready', failing: ['storage'] });
});

test('storage that never answers → 503 within 3 s, not a hang', async () => {
  app = await createApp(
    loadConfig({ ...testEnv(), S3_ENDPOINT: `http://127.0.0.1:${silentPort}` }),
    { patchWorker: false },
  );
  const t0 = performance.now();
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(performance.now() - t0).toBeLessThan(3000);
  expect(res.statusCode).toBe(503);
  expect(res.json().failing).toEqual(['storage']);
}, 10_000);

test('database unreachable → failing contains database', async () => {
  app = await createApp(
    loadConfig({ ...testEnv(), DATABASE_URL: 'postgres://nope:nope@127.0.0.1:1/x' }),
    { patchWorker: false },
  );
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(503);
  expect(res.json().failing).toContain('database');
  expect(JSON.stringify(res.json())).not.toMatch(/ECONNREFUSED|nope|127\.0\.0\.1/);
}, 10_000);
