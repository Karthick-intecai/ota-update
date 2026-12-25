import { Controller, Get, Inject, Query } from '@nestjs/common';
import { and, desc, eq, gte, lt, or, sql, type SQL } from 'drizzle-orm';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { tenantTx } from '../authz/tenant';
import type { Db } from '../db/client';
import { auditEvents, ciTokens, personalTokens } from '../db/schema';
import { forbidden } from '../http/api-error';
import { DEFAULT_PAGE_SIZE, pageQuery } from '../http/pagination';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { DB } from '../tokens';

/** Who made a change: a browser session, a personal token or a CI token (spec 5.7). */
export type AuditActor =
  | { kind: 'session'; userId: string; sessionId?: string }
  /** `tokenId` is the token's public ID; null once the token row is gone (its project deleted). */
  | { kind: 'pat'; userId: string; tokenId: string | null; prefix: string }
  | { kind: 'ci'; tokenId: string | null; prefix: string };

export interface AuditEvent {
  id: string;
  action: string;
  actor: AuditActor;
  target: { type: string; id: string } | null;
  /** Before/after of the changed fields only; never secrets. */
  changes: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: Date;
}

/** The stored `actor` column, as `audit()` and `audit_mirror_security_event` write it. */
type StoredActor =
  | { type: 'user'; userId: string; sessionId?: string }
  | { type: 'personal_token'; userId: string; tokenId: string; prefix: string }
  | { type: 'ci_token'; tokenId: string; prefix: string };

const timestamp = z.iso
  .datetime({ offset: true, message: 'Must be an ISO 8601 date-time' })
  .transform((value) => new Date(value));

const auditQuery = pageQuery.extend({
  action: z.string().min(1).optional(),
  /** A user ID, or a personal or CI token's public ID. */
  actorId: z.string().min(1).optional(),
  targetType: z.string().min(1).optional(),
  targetId: z.string().min(1).optional(),
  /** Inclusive. */
  since: timestamp.optional(),
  /** Exclusive. */
  until: timestamp.optional(),
});

function toActor(stored: StoredActor, tokenPublicId: string | null): AuditActor {
  switch (stored.type) {
    case 'personal_token':
      return { kind: 'pat', userId: stored.userId, tokenId: tokenPublicId, prefix: stored.prefix };
    case 'ci_token':
      return { kind: 'ci', tokenId: tokenPublicId, prefix: stored.prefix };
    case 'user':
      return {
        kind: 'session',
        userId: stored.userId,
        ...(stored.sessionId && { sessionId: stored.sessionId }),
      };
  }
}

/**
 * The organization's audit log (spec 5.7): every role reads it (`org.read`). A CI token never does:
 * audit rows carry no project, so a project-scoped token would see the whole organization, its
 * members' sessions, IPs and role changes included (spec 5.5).
 */
@Controller('v1/orgs/:org/audit-events')
export class AuditController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Newest first, filtered by action, actor, target and time, with cursor pagination. */
  @Get()
  @Requires('org.read')
  list(
    @Ctx() ctx: RequestContext,
    @Query(new ZodPipe(auditQuery)) query: z.output<typeof auditQuery>,
  ): Promise<{ items: AuditEvent[]; nextCursor: string | null }> {
    if (ctx.principal.kind === 'ci') throw forbidden('A CI token cannot read the audit log.');
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    // Token IDs are stored as internal UUIDs; the API speaks public IDs.
    const tokenId = sql`(${auditEvents.actor} ->> 'tokenId')::uuid`;
    const tokenPublicId = sql<
      string | null
    >`coalesce(${ciTokens.publicId}, ${personalTokens.publicId})`;
    const where: (SQL | undefined)[] = [
      eq(auditEvents.orgId, ctx.org!.id),
      query.action === undefined ? undefined : eq(auditEvents.action, query.action),
      query.actorId === undefined
        ? undefined
        : or(
            sql`${auditEvents.actor} ->> 'userId' = ${query.actorId}`,
            eq(ciTokens.publicId, query.actorId),
            eq(personalTokens.publicId, query.actorId),
          ),
      query.targetType === undefined ? undefined : eq(auditEvents.targetType, query.targetType),
      query.targetId === undefined ? undefined : eq(auditEvents.targetId, query.targetId),
      query.since === undefined ? undefined : gte(auditEvents.createdAt, query.since),
      query.until === undefined ? undefined : lt(auditEvents.createdAt, query.until),
      query.cursor === undefined
        ? undefined
        : sql`(${auditEvents.createdAt}, ${auditEvents.id}) <
              (select created_at, id from audit_events where id = ${query.cursor})`,
    ];
    return tenantTx(this.db, ctx, async (tx) => {
      const rows = await tx
        .select({
          id: auditEvents.id,
          action: auditEvents.action,
          actor: auditEvents.actor,
          tokenPublicId,
          targetType: auditEvents.targetType,
          targetId: auditEvents.targetId,
          changes: auditEvents.changes,
          ip: auditEvents.ip,
          userAgent: auditEvents.userAgent,
          requestId: auditEvents.requestId,
          createdAt: auditEvents.createdAt,
        })
        .from(auditEvents)
        .leftJoin(ciTokens, eq(ciTokens.id, tokenId))
        .leftJoin(personalTokens, eq(personalTokens.id, tokenId))
        .where(and(...where))
        .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
        .limit(limit + 1);
      const items = rows
        .slice(0, limit)
        .map(({ actor, tokenPublicId, targetType, targetId, ...row }) => ({
          ...row,
          actor: toActor(actor as StoredActor, tokenPublicId),
          target: targetType && targetId ? { type: targetType, id: targetId } : null,
        }));
      return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
    });
  }
}
