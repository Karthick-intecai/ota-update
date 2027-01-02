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
    if (events.length === 0) return { accepted: 0, dropped: parsed.invalid };
    // Every install id counts: a random id first can't hide the real ones behind it.
    for (const installId of new Set(events.map((e) => e.identity.installId))) {
      limit(this.limiters.ingestPerInstall, `${app.appId}\n${installId}`, reply);
    }

    const receivedAt = new Date().toISOString();
    const fixTime = timeCorrector(parsed.envelope.sentAt, receivedAt);
    let bytes = 0;
    const eventRows: EventRow[] = [];
    const sessionRows: SessionRow[] = [];
    let dropped = parsed.invalid;
    for (const raw of events) {
      const e = scrubEvent(raw);
      const payload = JSON.stringify(e);
      if (Buffer.byteLength(payload) > MAX_EVENT_BYTES) {
        dropped++;
        continue;
      }
      bytes += Buffer.byteLength(payload);
      const identity = toIdentity(app, e, receivedAt);
      if (e.type === 'session') {
        const s = e.session!;
        sessionRows.push({ ...identity, ...s, startedAt: fixTime(s.startedAt) });
      } else {
        eventRows.push({
          ...identity,
          eventId: e.eventId,
          type: e.type,
          level: e.level,
          timestamp: fixTime(e.timestamp),
          exceptionType: e.exception?.type ?? '',
          exceptionValue: e.exception?.value ?? '',
          mechanism: e.exception?.mechanism ?? '',
          handled: e.exception?.handled ?? true,
          message: e.message ?? '',
          payload,
        });
      }
    }
    const budget = this.limiters.ingestBytesPerApp.take(app.appId, bytes);
    if (!budget.ok) {
      void reply.header('retry-after', String(budget.retryAfterSec));
      throw new ApiError('rate_limited', 429, 'Daily crash data limit reached. Try again later.');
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

const DAY_MS = 24 * 3600 * 1000;
/** How far back a phone's own time is believed: its queue keeps reports for 72 h. */
const OLDEST_MS = 30 * DAY_MS;
/** How far ahead of the server a phone's time may be. */
const NEWEST_MS = 10 * 60 * 1000;

/**
 * A phone's clock can be years off (a reset clock before network time). Inside a sane window
 * its time is kept exactly, so a retried envelope stores the same value and collapses. Outside,
 * the time is moved by the gap between the envelope's `sentAt` and the receive time, rounded to
 * the minute so retries still agree. If even that is out of the window, the receive time is used.
 */
export function timeCorrector(sentAt: string, receivedAt: string): (ts: string) => string {
  const received = Date.parse(receivedAt);
  const sane = (ms: number) => ms >= received - OLDEST_MS && ms <= received + NEWEST_MS;
  const skew = Math.round((received - Date.parse(sentAt)) / 60_000) * 60_000;
  return (ts) => {
    const ms = Date.parse(ts);
    if (sane(ms)) return ts;
    const moved = ms + skew;
    return new Date(sane(moved) ? moved : received).toISOString();
  };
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
