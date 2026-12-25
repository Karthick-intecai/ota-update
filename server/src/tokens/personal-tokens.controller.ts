import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { userIdOf } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { withTx, type Db } from '../db/client';
import { personalTokens } from '../db/schema';
import { forbidden, notFound } from '../http/api-error';
import { Ctx, type RequestContext } from '../http/request-context';
import { recordSecurityEvent } from '../security/security-events';
import { DB } from '../tokens';

export interface PersonalTokenItem {
  id: string;
  name: string;
  prefix: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  /** The personal token this request was made with. */
  current: boolean;
}

/**
 * The signed-in user's personal (CLI) tokens, made by `ota login` (spec 5.5). `user.self`: a
 * browser session, or a personal token, which may list them (the CLI finds its own ID as the
 * `current` one) and revoke itself (`ota logout`), but no other token.
 */
@Controller('v1/me/tokens')
export class PersonalTokensController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The user's unrevoked, unexpired tokens, newest first; never their values. */
  @Get()
  @Requires('user.self')
  async list(@Ctx() ctx: RequestContext): Promise<{ items: PersonalTokenItem[] }> {
    const rows = await this.db
      .select({
        id: personalTokens.publicId,
        internalId: personalTokens.id,
        name: personalTokens.name,
        prefix: personalTokens.tokenPrefix,
        createdAt: personalTokens.createdAt,
        expiresAt: personalTokens.expiresAt,
        lastUsedAt: personalTokens.lastUsedAt,
      })
      .from(personalTokens)
      .where(
        and(
          eq(personalTokens.userId, userIdOf(ctx.principal)),
          isNull(personalTokens.revokedAt),
          gt(personalTokens.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(personalTokens.createdAt), desc(personalTokens.id));
    const currentId = ctx.principal.kind === 'pat' ? ctx.principal.tokenId : undefined;
    return {
      items: rows.map(({ internalId, ...item }) => ({
        ...item,
        current: internalId === currentId,
      })),
    };
  }

  /**
   * Revokes one of the user's tokens: its very next request is 401 (tokens are looked up on every
   * request). Records `pat.revoked` in the same transaction. A personal token may revoke only
   * itself (403 otherwise); another user's token, or an unknown or revoked one, is 404.
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('user.self')
  async revoke(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    const userId = userIdOf(ctx.principal);
    const revoked = await withTx(this.db, async (tx) => {
      const rows = await tx
        .update(personalTokens)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(personalTokens.publicId, id),
            eq(personalTokens.userId, userId),
            isNull(personalTokens.revokedAt),
            ctx.principal.kind === 'pat' ? eq(personalTokens.id, ctx.principal.tokenId) : undefined,
          ),
        )
        .returning({ id: personalTokens.id });
      if (rows.length === 0) return false;
      await recordSecurityEvent(tx, {
        userId,
        action: 'pat.revoked',
        ip: ctx.ip,
        userAgent: ctx.userAgent ?? undefined,
        details: { tokenId: id },
      });
      return true;
    });
    if (revoked) return;
    if (ctx.principal.kind === 'pat') throw forbidden('A personal token can only revoke itself.');
    throw notFound('No such personal token.');
  }
}
