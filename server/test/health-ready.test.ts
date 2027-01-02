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

// A stand-in OpenBao answering /v1/sys/health with a fixed status (200 active, 503 sealed,
// 501 not initialized), like the real one.
async function fakeBao(status: number): Promise<{ url: string; close: () => Promise<void> }> {
  const { createServer: http } = await import('node:http');
  const srv = http((req, res) => {
    res.statusCode = req.url?.startsWith('/v1/sys/health') ? status : 404;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ initialized: status !== 501, sealed: status === 503 }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => srv.close(() => r())) };
}

const withKeySafe = (url: string) =>
  loadConfig({ ...testEnv(), OTA_KEY_SAFE_URL: url, OTA_KEY_SAFE_TOKEN: 'any-token' });

test('key safe unsealed → ready', async () => {
  const bao = await fakeBao(200);
  app = await createApp(withKeySafe(bao.url), { patchWorker: false });
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ready' });
  await bao.close();
});

test('key safe sealed → 503, failing key_safe, keySafe sealed', async () => {
  const bao = await fakeBao(503);
  app = await createApp(withKeySafe(bao.url), { patchWorker: false });
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(503);
  expect(res.json()).toEqual({ status: 'not_ready', failing: ['key_safe'], keySafe: 'sealed' });
  await bao.close();
});

test('key safe not initialized → keySafe uninitialized', async () => {
  const bao = await fakeBao(501);
  app = await createApp(withKeySafe(bao.url), { patchWorker: false });
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(503);
  expect(res.json()).toMatchObject({ failing: ['key_safe'], keySafe: 'uninitialized' });
  await bao.close();
});

test('key safe unreachable or hanging → keySafe down, within 3 s', async () => {
  for (const url of ['http://127.0.0.1:1', `http://127.0.0.1:${silentPort}`]) {
    app = await createApp(withKeySafe(url), { patchWorker: false });
    const t0 = performance.now();
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(res.json()).toMatchObject({ failing: ['key_safe'], keySafe: 'down' });
    await app.close();
    app = undefined;
  }
}, 15_000);

test('no key safe configured → not checked', async () => {
  app = await createApp(
    loadConfig({ ...testEnv(), OTA_KEY_SAFE_URL: 'http://127.0.0.1:1', OTA_KEY_SAFE_TOKEN: '' }),
    { patchWorker: false },
  );
  expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
});

test('ClickHouse unreachable → 503 naming events only; liveness still 200', async () => {
  app = await createApp(loadConfig({ ...testEnv(), CLICKHOUSE_URL: 'http://127.0.0.1:1' }), {
    patchWorker: false,
  });
  const res = await app.inject({ method: 'GET', url: '/health/ready' });
  expect(res.statusCode).toBe(503);
  expect(res.json()).toEqual({ status: 'not_ready', failing: ['events'] });
  expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
});
