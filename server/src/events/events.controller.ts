import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { tenantTx } from '../authz/tenant';
import type { Db } from '../db/client';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { resolveApp } from '../projects/catalog.service';
import { DB } from '../tokens';
import { EVENT_STORE, type EventStore } from './event-store';

const eventsQuery = z.object({
  type: z.enum(['crash', 'error', 'anr', 'hang', 'message']).optional(),
  updateId: z.string().min(1).max(64).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
  limit: z
    .string()
    .regex(/^\d+$/, 'Must be a whole number')
    .transform(Number)
    .pipe(z.number().int().min(1, 'Must be at least 1').max(200, 'Must be at most 200'))
    .optional(),
});

/** One event as the dashboard lists it: no payload (it can hold device detail). */
export interface EventView {
  eventId: string;
  type: string;
  level: string;
  timestamp: string;
  platform: string;
  nativeVersion: string;
  nativeBuild: string;
  updateId: string;
  message: string;
  exceptionType: string;
  exceptionValue: string;
  /** How it was caught: jvm, ndk, anr, signal, mach, nsexception, cpp, js, js_promise, hang. */
  mechanism: string;
}

/** An app's recent crash and error events, newest first (Phase 3.1 goal 13). Every role reads. */
@Controller('v1/orgs/:org/projects/:project/apps/:app/events')
export class EventsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EVENT_STORE) private readonly events: EventStore,
  ) {}

  @Get()
  @Requires('org.read')
  async list(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') appSlug: string,
    @Query(new ZodPipe(eventsQuery)) q: z.output<typeof eventsQuery>,
  ): Promise<{ items: EventView[]; nextBefore: string | null }> {
    const app = await tenantTx(this.db, ctx, (tx) => resolveApp(tx, ctx, project, appSlug));
    const limit = q.limit ?? 50;
    // One extra row says whether there is a next page.
    const rows = await this.events.listEvents(ctx.org!.id, {
      appId: app.internalId,
      type: q.type,
      updateId: q.updateId,
      before: q.before,
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        eventId: r.eventId,
        type: r.type,
        level: r.level,
        timestamp: r.timestamp,
        platform: r.platform,
        nativeVersion: r.nativeVersion,
        nativeBuild: r.nativeBuild,
        updateId: r.updateId,
        message: r.message,
        exceptionType: r.exceptionType,
        exceptionValue: r.exceptionValue,
        mechanism: r.mechanism,
      })),
      nextBefore: rows.length > limit ? page[page.length - 1]!.timestamp : null,
    };
  }
}
