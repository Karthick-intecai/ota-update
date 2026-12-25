import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Req } from '@nestjs/common';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import * as z from 'zod';
import type { Auth } from '../auth/auth';
import { apiError, requireVerifiedSession } from '../auth/session';
import { withTx, type Db } from '../db/client';
import { securityEvents, session } from '../db/schema';
import { recordSecurityEvent } from '../security/security-events';
import { AUTH, DB } from '../tokens';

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

/** Cursor pagination (Global Constraints): 50 per page by default, at most 200. */
const pageQuery = z.object({
  limit: z
    .string()
    .regex(/^\d+$/, 'Must be a whole number')
    .transform(Number)
    .pipe(z.number().int().min(1, 'Must be at least 1').max(200, 'Must be at most 200'))
    .optional(),
  /** The `nextCursor` of the previous page: the ID of its last event. */
  cursor: z.uuid('Not a cursor from this list').optional(),
});

function parsePage(query: unknown): { limit: number; cursor?: string } {
  const parsed = pageQuery.safeParse(query ?? {});
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw apiError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'Invalid query.', fields);
  }
  return { limit: parsed.data.limit ?? 50, cursor: parsed.data.cursor };
}

/**
 * The signed-in user's own sessions and security events (spec 5.1, 5.7). Session only: until Task
 * 7's AuthzGuard (`session.manage`), each route checks the Better Auth session itself.
 */
@Controller('v1/me')
export class SecurityController {
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** The user's unexpired sessions, newest first. Tokens are never returned. */
  @Get('sessions')
  async sessions(@Req() req: FastifyRequest): Promise<{ items: SessionItem[] }> {
    const current = await requireVerifiedSession(this.auth, req.headers);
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
      .where(and(eq(session.userId, current.user.id), gt(session.expiresAt, new Date())))
      .orderBy(desc(session.createdAt), desc(session.id));
    return { items: rows.map((r) => ({ ...r, current: r.id === current.session.id })) };
  }

  /**
   * Revokes one of the user's sessions: its cookie gets 401 on the next request (sessions are
   * read from the database on every request). Records `session.revoked` in the same transaction.
   * Another user's session, or an unknown ID, is 404.
   */
  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeSession(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    const current = await requireVerifiedSession(this.auth, req.headers);
    const revoked = await withTx(this.db, async (tx) => {
      const rows = await tx
        .delete(session)
        .where(and(eq(session.id, id), eq(session.userId, current.user.id)))
        .returning({ id: session.id });
      if (rows.length === 0) return false;
      await recordSecurityEvent(tx, {
        userId: current.user.id,
        action: 'session.revoked',
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        details: { sessionId: id },
      });
      return true;
    });
    if (!revoked) throw apiError(HttpStatus.NOT_FOUND, 'not_found', 'No such session.');
  }

  /** The user's security events, newest first, with cursor pagination (`?limit=&cursor=`). */
  @Get('security-events')
  async securityEvents(
    @Req() req: FastifyRequest,
  ): Promise<{ items: SecurityEventItem[]; nextCursor: string | null }> {
    const current = await requireVerifiedSession(this.auth, req.headers);
    const { limit, cursor } = parsePage(req.query);
    const mine = eq(securityEvents.userId, current.user.id);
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
                    where id = ${cursor} and user_id = ${current.user.id})`,
            )
          : mine,
      )
      .orderBy(desc(securityEvents.createdAt), desc(securityEvents.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
  }
}
