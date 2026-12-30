import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../authz/requires.decorator';
import type { Db } from '../db/client';
import { deviceResolveIngestKey } from '../db/definer';
import { DeviceLimiters } from '../delivery/rate-limit';
import {
  EVENT_STORE,
  type EventRow,
  type EventStore,
  type SessionRow,
} from '../events/event-store';
import { limit } from '../expo/expo.controller';
import { ApiError } from '../http/api-error';
import { DB } from '../tokens';
import { parseEnvelope, type Event } from './envelope';
import { scrubEvent } from './scrub';

/** Larger events are dropped and counted (spec Global Constraints). */
export const MAX_EVENT_BYTES = 256 * 1024;

const unauthorized = () => new ApiError('unauthorized', 401, 'Unknown or revoked ingest key.');

/**
 * Crash, error and session reports from `@ota/observability` (Phase 3.1 §10). Public: the
 * device authenticates with its app's ingest key alone. The body arrives through
 * `installIngestBodyGuard` (size caps, gzip).
 */
@Controller('i/v1')
export class IngestController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DeviceLimiters) private readonly limiters: DeviceLimiters,
    @Inject(EVENT_STORE) private readonly events: EventStore,
  ) {}

  @Post('envelope')
  @Public()
  @HttpCode(200)
  async envelope(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ): Promise<{ accepted: number; dropped: number }> {
    limit(this.limiters.ingestPerIp, req.ip, reply);
    const key = req.headers['x-ota-ingest-key'];
    if (typeof key !== 'string' || key.length === 0 || key.length > 64) throw unauthorized();
    const app = await deviceResolveIngestKey(this.db, key);
    if (!app) throw unauthorized();
    limit(this.limiters.ingestPerApp, app.appId, reply);

    const parsed = parseEnvelope(body);
    if (!parsed.ok) throw new ApiError('bad_request', 400, parsed.error);
    const { events } = parsed.envelope;
    for (const e of events) {
      if (e.identity.appId !== app.publicId || !app.platforms.includes(e.identity.platform)) {
        throw unauthorized();
      }
    }
    limit(this.limiters.ingestPerInstall, `${app.appId}\n${events[0]!.identity.installId}`, reply);

    const receivedAt = new Date().toISOString();
    const eventRows: EventRow[] = [];
    const sessionRows: SessionRow[] = [];
    let dropped = 0;
    for (const raw of events) {
      const e = scrubEvent(raw);
      const payload = JSON.stringify(e);
      if (Buffer.byteLength(payload) > MAX_EVENT_BYTES) {
        dropped++;
        continue;
      }
      const identity = toIdentity(app, e, receivedAt);
      if (e.type === 'session') {
        const s = e.session!;
        sessionRows.push({ ...identity, ...s });
      } else {
        eventRows.push({
          ...identity,
          eventId: e.eventId,
          type: e.type,
          level: e.level,
          timestamp: e.timestamp,
          exceptionType: e.exception?.type ?? '',
          exceptionValue: e.exception?.value ?? '',
          mechanism: e.exception?.mechanism ?? '',
          handled: e.exception?.handled ?? true,
          message: e.message ?? '',
          payload,
        });
      }
    }
    try {
      await this.events.insertEvents(eventRows);
      await this.events.insertSessions(sessionRows);
    } catch {
      void reply.header('retry-after', '60');
      throw new ApiError('unavailable', 503, 'Event storage is unavailable. Try again later.');
    }
    return { accepted: eventRows.length + sessionRows.length, dropped };
  }
}

function toIdentity(
  app: { orgId: string; projectId: string; appId: string },
  e: Event,
  receivedAt: string,
) {
  const i = e.identity;
  return {
    orgId: app.orgId,
    projectId: app.projectId,
    appId: app.appId,
    platform: i.platform,
    nativeVersion: i.nativeVersion,
    nativeBuild: i.nativeBuild,
    runtimeVersion: i.runtimeVersion ?? '',
    updateId: i.updateId ?? '',
    channel: i.channel ?? '',
    installId: i.installId,
    identitySource: i.identitySource,
    receivedAt,
  };
}
