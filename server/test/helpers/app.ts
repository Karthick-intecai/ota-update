import type { EventStore } from '../../src/events/event-store';
import type { KeySafe } from '../../src/keys/key-safe';
import { createServer } from 'node:net';
import type { FunnelRecorder } from '../../src/funnel/funnel-recorder.service';
import type { Type } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { loadConfig, type Config } from '../../src/config';
import type { PoolOptions } from '../../src/db/client';
import type { DeviceLimits } from '../../src/delivery/rate-limit';
import { createApp } from '../../src/main';
import { testEnv } from './env';

export interface TestApp {
  app: NestFastifyApplication;
  /** Where the app listens, e.g. `http://localhost:54321`; also its `OTA_PUBLIC_URL`. */
  url: string;
  config: Config;
  close(): Promise<void>;
}

/** A free TCP port on this machine (the OS picks it; it is released before returning). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Starts the real app on a random port, so links in emails, redirects and cookies are real. Its
 * `OTA_PUBLIC_URL` is that address on `localhost` (cookies are not `Secure`, as in local dev).
 * `env` overrides the test environment; `options.pool` sizes the app's database pool, and
 * `options.controllers` adds test-only routes.
 */
export async function startTestApp(
  env: NodeJS.ProcessEnv = {},
  options: {
    pool?: PoolOptions;
    controllers?: Type[];
    deviceLimits?: Partial<DeviceLimits>;
    funnel?: FunnelRecorder;
    keySafe?: KeySafe;
    events?: EventStore;
  } = {},
): Promise<TestApp> {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const config = loadConfig({ ...testEnv(), OTA_PUBLIC_URL: url, ...env });
  const app = await createApp(config, {
    pool: options.pool,
    extraControllers: options.controllers,
    deviceLimits: options.deviceLimits,
    funnel: options.funnel,
    keySafe: options.keySafe,
    events: options.events,
  });
  await app.listen(port, 'localhost');
  return { app, url, config, close: () => app.close() };
}
