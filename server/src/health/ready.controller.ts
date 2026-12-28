import { Controller, Get, Inject, Res } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { Public } from '../authz/requires.decorator';
import { DB } from '../tokens';
import type { Db } from '../db/client';
import { BlobStore } from '../storage/blob-store';

/** Each dependency check gives up after this long, so a hung dependency answers 503, not a hang. */
const CHECK_TIMEOUT_MS = 2000;

export type ReadyResponse =
  { status: 'ready' } | { status: 'not_ready'; failing: ('database' | 'storage')[] };

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Readiness: the database and release-file storage both answer. Used by the production stack's
 * health check and an external uptime checker. Names a failing dependency, never the error.
 */
@Controller('health/ready')
export class ReadyController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(BlobStore) private readonly store: BlobStore,
  ) {}

  @Get()
  @Public()
  async check(@Res({ passthrough: true }) reply: FastifyReply): Promise<ReadyResponse> {
    const [database, storage] = await Promise.allSettled([
      withTimeout(this.db.execute(sql`select 1`), CHECK_TIMEOUT_MS),
      withTimeout(this.store.ping(CHECK_TIMEOUT_MS), CHECK_TIMEOUT_MS),
    ]);
    const failing: ('database' | 'storage')[] = [];
    if (database.status === 'rejected') failing.push('database');
    if (storage.status === 'rejected') failing.push('storage');
    if (failing.length === 0) return { status: 'ready' };
    reply.status(503);
    return { status: 'not_ready', failing };
  }
}
