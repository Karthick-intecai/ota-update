import 'reflect-metadata';
import type { FunnelRecorder } from './funnel/funnel-recorder.service';
import { randomUUID } from 'node:crypto';
import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { PatchWorker } from './patches/worker';
import type { DeviceLimits } from './delivery/rate-limit';
import { ClickHouseEventStore, type EventStore } from './events/event-store';
import { installIngestBodyGuard } from './ingest/body-guard';
import { BlobStore } from './storage/blob-store';
import { AppModule } from './app.module';
import { pendingSignInEmail } from './auth/account-security';
import { createAuth } from './auth/auth';
import { mountAuth } from './auth/mount';
import { applySignInLimiter, SignInLimiter } from './auth/rate-limit';
import { assertAppRoleIsSafe, ConfigError, loadConfig, type Config } from './config';
import type { KeySafe } from './keys/key-safe';
import { createDb, type PoolOptions } from './db/client';
import { createMailer } from './mail/mailer';

/**
 * Builds the app without listening, so tests can use `app.inject()` or listen themselves. Nothing
 * connects here: the database pool and the mail transport connect on first use, so `/health`
 * answers without either. The database role is checked by `bootstrap`, at startup. `options.pool`
 * sizes the database pool (tests use a small one); `options.extraControllers` adds test-only routes;
 * `options.patchWorker` runs the patch worker in this process (`bootstrap` passes `PATCH_WORKER`).
 */
export async function createApp(
  config: Config = loadConfig(),
  options: {
    pool?: PoolOptions;
    extraControllers?: Type[];
    patchWorker?: boolean;
    deviceLimits?: Partial<DeviceLimits>;
    funnel?: FunnelRecorder;
    /** Replaces the key safe from config (tests). */
    keySafe?: KeySafe;
    /** Replaces the ClickHouse event store from config (tests). */
    events?: EventStore;
  } = {},
): Promise<NestFastifyApplication> {
  const { db, pool } = createDb(config.databaseUrl, options.pool);
  const mailer = createMailer(config.smtpUrl, config.mailFrom);
  const auth = createAuth(config, db, mailer);
  const store = new BlobStore(config.s3);
  const ownEvents = options.events ? undefined : new ClickHouseEventStore(config.clickhouse);
  const events = options.events ?? ownEvents!;

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot({
      config,
      db,
      auth,
      mailer,
      store,
      deviceLimits: options.deviceLimits,
      extraControllers: options.extraControllers,
      funnel: options.funnel,
      keySafe: options.keySafe,
      events,
    }),
    // No trusted proxy: the socket address is the client, and X-Forwarded-For is ignored.
    // Request IDs are UUIDs, so audit rows can be matched to logs across restarts.
    // 8 MiB: a 2000-file release's signed description and rollback, base64, pass 1 MiB.
    new FastifyAdapter({
      bodyLimit: 8 * 1024 * 1024,
      trustProxy: config.trustProxy.length > 0 ? config.trustProxy : false,
      genReqId: () => randomUUID(),
    }),
    { logger: process.env.NODE_ENV === 'test' ? false : ['log', 'warn', 'error'] },
  );
  const fastify = app.getHttpAdapter().getInstance();
  installIngestBodyGuard(fastify);
  applySignInLimiter(fastify, new SignInLimiter(db), {
    pendingSignInEmail: async (request) =>
      pendingSignInEmail(await auth.$context, request.headers.cookie),
  });
  mountAuth(fastify, auth);
  const worker = options.patchWorker ? new PatchWorker(db, store) : null;
  fastify.addHook('onClose', async () => {
    await worker?.stop();
    mailer.close();
    await pool.end();
    await ownEvents?.close();
  });
  await app.init();
  worker?.start();
  return app;
}

/** Starts the server; refuses to (exit code 1) on a bad configuration or an unsafe database role. */
async function bootstrap(): Promise<void> {
  try {
    const config = loadConfig();
    await assertAppRoleIsSafe(config.databaseUrl);
    const app = await createApp(config, { patchWorker: config.patchWorker });
    const port = Number(process.env.OTA_SERVER_PORT ?? 4000);
    await app.listen(port, '0.0.0.0');
  } catch (err) {
    // A configuration problem is explained by its message; anything else needs its stack.
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}

if (require.main === module) {
  void bootstrap();
}
