import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, expect, test } from 'vitest';
import { version } from '../package.json';
import { createApp } from '../src/main';

let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  delete process.env.DATABASE_URL;
});

test('GET /health returns 200 with service status and version', async () => {
  app = await createApp();
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok', service: 'ota-server', version });
});

test('GET /health stays 200 when the database is unreachable (liveness only)', async () => {
  process.env.DATABASE_URL = 'postgres://nope:1/x';
  app = await createApp();
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.statusCode).toBe(200);
});
