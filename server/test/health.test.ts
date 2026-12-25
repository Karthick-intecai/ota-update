import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, expect, test } from 'vitest';
import { version } from '../package.json';
import { loadConfig } from '../src/config';
import { createApp } from '../src/main';
import { testEnv } from './helpers/env';

let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

test('GET /health returns 200 with service status and version', async () => {
  app = await createApp(loadConfig(testEnv()));
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok', service: 'ota-server', version });
});

test('GET /health stays 200 when the database and mail server are unreachable (liveness only)', async () => {
  app = await createApp(
    loadConfig({
      ...testEnv(),
      DATABASE_URL: 'postgres://nope:nope@127.0.0.1:1/x',
      SMTP_URL: 'smtp://127.0.0.1:1',
    }),
  );
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.statusCode).toBe(200);
});
