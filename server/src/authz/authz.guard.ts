import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import * as z from 'zod';
import type { Auth } from '../auth/auth';
import { toWebHeaders } from '../auth/mount';
import { withTenant, type Db } from '../db/client';
import { envReleaseRule, resolveCiToken, resolveMembership } from '../db/definer';
import { ciTokens, organizations, personalTokens, user } from '../db/schema';
import { ApiError, notFound, unauthenticated } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import type { Config } from '../config';
import { AUTH, CONFIG, DB } from '../tokens';
import { hashToken } from '../tokens/tokens';
import { enforce } from './enforce';
import { decide } from './permissions';
import { ENV_NAMES, type EnvName, type Principal } from './principal';
import { IS_PUBLIC, REQUIRES, type Requirement } from './requires.decorator';

/** `last_used_at` is written at most once a minute (Global Constraints). */
const LAST_USED_EVERY_MS = 60_000;

const ciScopes = z.array(
  z.object({ env: z.enum(ENV_NAMES), actions: z.array(z.enum(['read', 'publish'])) }),
);

const BAD_TOKEN = 'This token is unknown, expired or revoked.';

/**
 * The request pipeline's gate, on every Nest route (spec 5.5, 5.8 wall 1). A `@Public` route
 * passes. A `@Requires` route needs a credential: `Authorization: Bearer ota_pat_…|ota_ci_…`
 * (looked up by hash on every request, no cache, so revocation takes effect at once), or else the
 * Better Auth session cookie. On an `:org` route it resolves the organization from the slug: a
 * membership for users, the token's own organization for CI tokens; anything else is 404. Then
 * `decide` answers, and `req.ctx` is set for the handler. A route with neither decorator is
 * refused as a server error.
 */
@Injectable()
export class AuthzGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DB) private readonly db: Db,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets)) return true;
    const requirement = this.reflector.getAllAndOverride<Requirement | undefined>(
      REQUIRES,
      targets,
    );
    if (!requirement) {
      throw new Error(
        `${context.getClass().name}.${context.getHandler().name} has neither @Requires nor @Public`,
      );
    }

    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const params = (req.params ?? {}) as Record<string, string | undefined>;
    const { principal, ciOrgSlug } = await this.resolvePrincipal(req);
    const resolved =
      params.org === undefined
        ? undefined
        : await this.resolveOrg(principal, ciOrgSlug, params.org);
    const org = resolved?.org;
    const env = requirement.envParam ? envFrom(params[requirement.envParam]) : undefined;

    if (resolved?.requireTwoFactor && principal.kind !== 'ci') {
      // Leaving the organization stays open (the leave route also removes others: not that).
      const leaving =
        requirement.permission === 'member.leave' && params.userId === principal.userId;
      if (!leaving && !(await this.hasTwoFactor(principal.userId))) {
        throw new ApiError(
          'two_factor_required',
          403,
          `${resolved.name} requires two-factor authentication. Set it up at ${this.config.dashboardUrl}/account/security.`,
        );
      }
    }
    // Who can release: read the environment's rule (people only; CI tokens act by their scopes).
    const releaseRule =
      requirement.permission === 'env.act' &&
      env !== undefined &&
      org &&
      principal.kind !== 'ci' &&
      params.project !== undefined &&
      params.app !== undefined
        ? await envReleaseRule(this.db, org.id, params.project, params.app, env, principal.userId)
        : undefined;
    enforce(
      decide({ principal, role: org?.role, permission: requirement.permission, env, releaseRule }),
    );
    req.ctx = {
      principal,
      org,
      requestId: req.id,
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
    };
    return true;
  }

  /** A bearer token when there is an `Authorization` header, else the session cookie. */
  private async resolvePrincipal(
    req: FastifyRequest,
  ): Promise<{ principal: Principal; ciOrgSlug?: string }> {
    const authorization = req.headers.authorization;
    if (authorization === undefined) return { principal: await this.resolveSession(req) };
    const token = /^Bearer (\S+)$/i.exec(authorization)?.[1] ?? '';
    if (token.startsWith('ota_pat_')) return { principal: await this.resolvePat(token) };
    if (token.startsWith('ota_ci_')) return this.resolveCi(token);
    throw unauthenticated(BAD_TOKEN);
  }

  /** Read from the database on every call (no cookie cache), so a revoked session fails at once. */
  private async resolveSession(req: FastifyRequest): Promise<Principal> {
    const found = await this.auth.api.getSession({ headers: toWebHeaders(req.headers) });
    if (!found) throw unauthenticated();
    if (!found.user.emailVerified) {
      throw new ApiError(
        'email_unverified',
        403,
        'Verify your email address first: follow the link in the email we sent you.',
      );
    }
    return {
      kind: 'session',
      userId: found.user.id,
      sessionId: found.session.id,
      createdAt: new Date(found.session.createdAt),
    };
  }

  /** Personal tokens are global rows, read with a plain query. */
  private async resolvePat(token: string): Promise<Principal> {
    const [row] = await this.db
      .select({
        id: personalTokens.id,
        userId: personalTokens.userId,
        prefix: personalTokens.tokenPrefix,
        expiresAt: personalTokens.expiresAt,
        revokedAt: personalTokens.revokedAt,
        lastUsedAt: personalTokens.lastUsedAt,
      })
      .from(personalTokens)
      .where(eq(personalTokens.tokenHash, hashToken(token)));
    const now = new Date();
    if (!row || row.revokedAt || row.expiresAt <= now) throw unauthenticated(BAD_TOKEN);
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_EVERY_MS) {
      await this.db
        .update(personalTokens)
        .set({ lastUsedAt: now })
        .where(eq(personalTokens.id, row.id));
    }
    return { kind: 'pat', userId: row.userId, tokenId: row.id, prefix: row.prefix };
  }

  /**
   * CI tokens are tenant rows, found by hash through `resolveCiToken`. One tenant transaction then
   * reads the token's organization slug and writes `last_used_at` when it is a minute old.
   */
  private async resolveCi(token: string): Promise<{ principal: Principal; ciOrgSlug: string }> {
    const found = await resolveCiToken(this.db, hashToken(token));
    const now = new Date();
    if (!found || found.revokedAt || found.expiresAt <= now) throw unauthenticated(BAD_TOKEN);
    const slug = await withTenant(this.db, found.orgId, async (tx) => {
      await tx
        .update(ciTokens)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(ciTokens.id, found.tokenId),
            or(
              isNull(ciTokens.lastUsedAt),
              lt(ciTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS)),
            ),
          ),
        );
      const [org] = await tx.select({ slug: organizations.slug }).from(organizations);
      return org!.slug;
    });
    return {
      principal: {
        kind: 'ci',
        tokenId: found.tokenId,
        prefix: token.slice(0, 8),
        orgId: found.orgId,
        projectId: found.projectId,
        scopes: ciScopes.parse(found.scopes),
      },
      ciOrgSlug: slug,
    };
  }

  /** The `:org` of the URL, or 404 when the caller is not in it: never 403 (spec 5.8). */
  private async resolveOrg(
    principal: Principal,
    ciOrgSlug: string | undefined,
    slug: string,
  ): Promise<{
    org: NonNullable<RequestContext['org']>;
    name?: string;
    requireTwoFactor: boolean;
  }> {
    if (principal.kind === 'ci') {
      if (slug !== ciOrgSlug) throw notFound('No such organization.');
      return { org: { id: principal.orgId, slug }, requireTwoFactor: false };
    }
    const membership = await resolveMembership(this.db, slug, principal.userId);
    if (!membership) throw notFound('No such organization.');
    return {
      org: { id: membership.orgId, slug, role: membership.role },
      name: membership.orgName,
      requireTwoFactor: membership.requireTwoFactor,
    };
  }

  /** Read on each such request, so turning two-factor on takes effect at once. */
  private async hasTwoFactor(userId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ on: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.id, userId));
    return row?.on === true;
  }
}

/** The environment named by a route parameter; any other value is 404. */
function envFrom(value: string | undefined): EnvName {
  const env = ENV_NAMES.find((name) => name === value);
  if (!env) throw notFound('No such environment.');
  return env;
}
