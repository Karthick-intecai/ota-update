import { Controller, Get, Inject, Res } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { Public } from '../authz/requires.decorator';
import { CONFIG, DB } from '../tokens';
import type { Config } from '../config';
import type { Db } from '../db/client';
import { EVENT_STORE, type EventStore } from '../events/event-store';
import { BlobStore } from '../storage/blob-store';

/** Each dependency check gives up after this long, so a hung dependency answers 503, not a hang. */
const CHECK_TIMEOUT_MS = 2000;

type Dependency = 'database' | 'storage' | 'key_safe' | 'events';
/** Why the key safe is failing: `sealed` needs `infra/prod/unseal.sh`. */
export type KeySafeState = 'sealed' | 'uninitialized' | 'down';

export type ReadyResponse =
  { status: 'ready' } | { status: 'not_ready'; failing: Dependency[]; keySafe?: KeySafeState };

/**
 * OpenBao's /v1/sys/health needs no token: 200 active (also 429/472/473 standby or replica),
 * 503 sealed, 501 not initialized.
 */
async function keySafeState(url: string, ms: number): Promise<KeySafeState | 'ok'> {
  try {
    const res = await fetch(new URL('/v1/sys/health', url), { signal: AbortSignal.timeout(ms) });
    if (res.status === 503) return 'sealed';
    if (res.status === 501) return 'uninitialized';
    return res.status === 200 || res.status === 429 ? 'ok' : 'down';
  } catch {
    return 'down';
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Readiness: the database and release-file storage answer, and the key safe (when configured) is
 * unsealed. Used by the production stack's
 * health check and an external uptime checker. Names a failing dependency, never the error.
 */
@Controller('health/ready')
export class ReadyController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(BlobStore) private readonly store: BlobStore,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(EVENT_STORE) private readonly events: EventStore,
  ) {}

  @Get()
  @Public()
  async check(@Res({ passthrough: true }) reply: FastifyReply): Promise<ReadyResponse> {
    const keySafe = this.config.keySafe;
    const [database, storage, safe, events] = await Promise.allSettled([
      withTimeout(this.db.execute(sql`select 1`), CHECK_TIMEOUT_MS),
      withTimeout(this.store.ping(CHECK_TIMEOUT_MS), CHECK_TIMEOUT_MS),
      keySafe ? keySafeState(keySafe.url, CHECK_TIMEOUT_MS) : Promise.resolve('ok' as const),
      withTimeout(this.events.ping(CHECK_TIMEOUT_MS), CHECK_TIMEOUT_MS),
    ]);
    const failing: Dependency[] = [];
    if (database.status === 'rejected') failing.push('database');
    if (storage.status === 'rejected') failing.push('storage');
    const safeState = safe.status === 'fulfilled' ? safe.value : 'down';
    if (safeState !== 'ok') failing.push('key_safe');
    // Events (ClickHouse) failing never stops OTA delivery; it only shows up here (spec goal 14).
    if (events.status === 'rejected') failing.push('events');
    if (failing.length === 0) return { status: 'ready' };
    reply.status(503);
    return safeState === 'ok'
      ? { status: 'not_ready', failing }
      : { status: 'not_ready', failing, keySafe: safeState };
  }
}
