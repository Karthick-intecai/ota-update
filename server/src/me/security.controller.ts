import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import * as z from 'zod';
import type { Principal } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { withTx, type Db } from '../db/client';
import { securityEvents, session } from '../db/schema';
import { notFound } from '../http/api-error';
import { Ctx, type RequestContext } from '../http/request-context';
import { DEFAULT_PAGE_SIZE, pageQuery } from '../http/pagination';
import { ZodPipe } from '../http/zod.pipe';
import { forgetTrustedDevices } from '../auth/trusted-devices';
import { recordSecurityEvent } from '../security/security-events';
import { DB } from '../tokens';

export interface SessionItem {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  /** The session this request was made with. */
  current: boolean;
}

export interface SecurityEventItem {
  id: string;
  action: string;
  ip: string | null;
  userAgent: string | null;
  details: unknown;
  createdAt: Date;
}

type SessionPrincipal = Extract<Principal, { kind: 'session' }>;

/** The session `session.manage` guarantees. */
function sessionOf(ctx: RequestContext): SessionPrincipal {
  if (ctx.principal.kind !== 'session') throw new Error('session.manage is session only');
  return ctx.principal;
}

/**
 * The signed-in user's own sessions and security events (spec 5.1, 5.7). Session only
 * (`session.manage`): a personal token is 403.
 */
@Controller('v1/me')
export class SecurityController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The user's unexpired sessions, newest first. Tokens are never returned. */
  @Get('sessions')
  @Requires('session.manage')
  async sessions(@Ctx() ctx: RequestContext): Promise<{ items: SessionItem[] }> {
    const current = sessionOf(ctx);
    const rows = await this.db
      .select({
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        expiresAt: session.expiresAt,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      })
      .from(session)
      .where(and(eq(session.userId, current.userId), gt(session.expiresAt, new Date())))
      .orderBy(desc(session.createdAt), desc(session.id));
    return { items: rows.map((r) => ({ ...r, current: r.id === current.sessionId })) };
  }

  /**
   * Revokes one of the user's sessions: its cookie gets 401 on the next request (sessions are
   * read from the database on every request). Records `session.revoked` in the same transaction.
   * Another user's session, or an unknown ID, is 404.
   */
  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('session.manage')
  async revokeSession(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    const current = sessionOf(ctx);
    const revoked = await withTx(this.db, async (tx) => {
      const rows = await tx
        .delete(session)
        .where(and(eq(session.id, id), eq(session.userId, current.userId)))
        .returning({ id: session.id });
      if (rows.length === 0) return false;
      await recordSecurityEvent(tx, {
        userId: current.userId,
        action: 'session.revoked',
        ip: ctx.ip,
        userAgent: ctx.userAgent ?? undefined,
        details: { sessionId: id },
      });
      return true;
    });
    if (!revoked) throw notFound('No such session.');
  }

  /**
   * Forgets every browser the user trusted with "trust this device": the next sign-in on each
   * asks for the code again. Records `two_factor.trusted_devices_forgotten` in the same
   * transaction. Session only.
   */
  @Post('trusted-devices/forget')
  @HttpCode(HttpStatus.OK)
  @Requires('session.manage')
  async forgetTrustedDevices(@Ctx() ctx: RequestContext): Promise<{ forgotten: number }> {
    const current = sessionOf(ctx);
    const forgotten = await withTx(this.db, async (tx) => {
      const count = await forgetTrustedDevices(tx, current.userId);
      await recordSecurityEvent(tx, {
        userId: current.userId,
        action: 'two_factor.trusted_devices_forgotten',
        ip: ctx.ip,
        userAgent: ctx.userAgent ?? undefined,
        details: { count },
      });
      return count;
    });
    return { forgotten };
  }

  /** The user's security events, newest first, with cursor pagination (`?limit=&cursor=`). */
  @Get('security-events')
  @Requires('session.manage')
  async securityEvents(
    @Ctx() ctx: RequestContext,
    @Query(new ZodPipe(pageQuery)) query: z.output<typeof pageQuery>,
  ): Promise<{ items: SecurityEventItem[]; nextCursor: string | null }> {
    const { userId } = sessionOf(ctx);
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor;
    const mine = eq(securityEvents.userId, userId);
    const rows = await this.db
      .select({
        id: securityEvents.id,
        action: securityEvents.action,
        ip: securityEvents.ip,
        userAgent: securityEvents.userAgent,
        details: securityEvents.details,
        createdAt: securityEvents.createdAt,
      })
      .from(securityEvents)
      .where(
        cursor
          ? and(
              mine,
              sql`(${securityEvents.createdAt}, ${securityEvents.id}) <
                  (select created_at, id from security_events
                    where id = ${cursor} and user_id = ${userId})`,
            )
          : mine,
      )
      .orderBy(desc(securityEvents.createdAt), desc(securityEvents.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
  }
}
