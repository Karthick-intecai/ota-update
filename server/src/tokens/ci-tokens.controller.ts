import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import * as z from 'zod';
import { audit } from '../audit/audit';
import { ENV_NAMES, userIdOf, type CiScope } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { tenantTx } from '../authz/tenant';
import type { Db } from '../db/client';
import { ciTokens } from '../db/schema';
import { notFound } from '../http/api-error';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { newPublicId } from '../ids';
import { resolveProject } from '../projects/catalog.service';
import { DB } from '../tokens';
import { mintToken } from './tokens';

const DAY_MS = 86_400_000;

const createBody = z.object({
  name: z.string().trim().min(1, 'Must not be empty').max(100, 'Must be at most 100 characters'),
  expiresInDays: z
    .number()
    .int('Must be a whole number of days')
    .min(1, 'Must be at least 1 day')
    .max(365, 'Must be at most 365 days'),
  scopes: z
    .array(
      z.strictObject({
        env: z.enum(ENV_NAMES),
        actions: z.array(z.enum(['read', 'publish'])).min(1, 'List at least one action'),
      }),
    )
    .min(1, 'List at least one environment')
    .refine((scopes) => new Set(scopes.map((s) => s.env)).size === scopes.length, {
      error: 'List each environment once',
    }),
});

export interface CiTokenItem {
  id: string;
  name: string;
  prefix: string;
  scopes: CiScope[];
  expiresAt: Date;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface CreatedCiToken {
  id: string;
  name: string;
  /** The token value, shown this once and never stored. */
  token: string;
  prefix: string;
  expiresAt: Date;
  scopes: CiScope[];
}

/**
 * A project's CI tokens (spec 5.5): created by an admin or owner with explicit environments ×
 * actions and an expiry of 1–365 days. All three routes need `ci_token.manage`: a browser session
 * of an admin or owner, signed in within 15 minutes. Token values are returned once at creation;
 * only their SHA-256 and first 8 characters are stored. The project is found through
 * `resolveProject`, so another project's token is 404 here.
 */
@Controller('v1/orgs/:org/projects/:project/ci-tokens')
export class CiTokensController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Requires('ci_token.manage')
  create(
    @Ctx() ctx: RequestContext,
    @Param('project') projectSlug: string,
    @Body(new ZodPipe(createBody)) body: z.infer<typeof createBody>,
  ): Promise<CreatedCiToken> {
    return tenantTx(this.db, ctx, async (tx) => {
      const project = await resolveProject(tx, ctx, projectSlug);
      const minted = mintToken('ci');
      const expiresAt = new Date(Date.now() + body.expiresInDays * DAY_MS);
      const [row] = await tx
        .insert(ciTokens)
        .values({
          publicId: newPublicId('cit'),
          orgId: ctx.org!.id,
          projectId: project.id,
          name: body.name,
          tokenHash: minted.hash,
          tokenPrefix: minted.prefix,
          scopes: body.scopes,
          createdBy: userIdOf(ctx.principal),
          expiresAt,
        })
        .returning({ id: ciTokens.publicId });
      await audit(
        tx,
        ctx,
        'ci_token.created',
        { type: 'ci_token', id: row!.id },
        {
          name: { to: body.name },
          scopes: { to: body.scopes },
          expiresAt: { to: expiresAt.toISOString() },
        },
      );
      return {
        id: row!.id,
        name: body.name,
        token: minted.value,
        prefix: minted.prefix,
        expiresAt,
        scopes: body.scopes,
      };
    });
  }

  /** The project's unrevoked tokens, newest first, expired ones included; never their values. */
  @Get()
  @Requires('ci_token.manage')
  list(
    @Ctx() ctx: RequestContext,
    @Param('project') projectSlug: string,
  ): Promise<{ items: CiTokenItem[] }> {
    return tenantTx(this.db, ctx, async (tx) => {
      const project = await resolveProject(tx, ctx, projectSlug);
      const rows = await tx
        .select({
          id: ciTokens.publicId,
          name: ciTokens.name,
          prefix: ciTokens.tokenPrefix,
          scopes: ciTokens.scopes,
          expiresAt: ciTokens.expiresAt,
          lastUsedAt: ciTokens.lastUsedAt,
          createdAt: ciTokens.createdAt,
        })
        .from(ciTokens)
        .where(and(eq(ciTokens.projectId, project.id), isNull(ciTokens.revokedAt)))
        .orderBy(desc(ciTokens.createdAt), desc(ciTokens.id));
      // `scopes` was validated by `createBody` when the row was written.
      return { items: rows.map((r) => ({ ...r, scopes: r.scopes as CiScope[] })) };
    });
  }

  /**
   * Revokes a token: its very next request is 401, as tokens are looked up on every request. An
   * unknown or already revoked token, or one of another project, is 404.
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('ci_token.manage')
  revoke(
    @Ctx() ctx: RequestContext,
    @Param('project') projectSlug: string,
    @Param('id') id: string,
  ): Promise<void> {
    return tenantTx(this.db, ctx, async (tx) => {
      const project = await resolveProject(tx, ctx, projectSlug);
      const rows = await tx
        .update(ciTokens)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(ciTokens.projectId, project.id),
            eq(ciTokens.publicId, id),
            isNull(ciTokens.revokedAt),
          ),
        )
        .returning({ id: ciTokens.id });
      if (rows.length === 0) throw notFound('No such CI token.');
      await audit(
        tx,
        ctx,
        'ci_token.revoked',
        { type: 'ci_token', id },
        { revoked: { from: false, to: true } },
      );
    });
  }
}
