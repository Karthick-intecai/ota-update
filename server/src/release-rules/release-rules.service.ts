import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { audit } from '../audit/audit';
import type { EnvName } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Db, Tx } from '../db/client';
import type { ReleaseAccess } from '../db/definer';
import { environmentReleasers, environments, memberships, user } from '../db/schema';
import { ApiError } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { resolveEnvironment } from '../projects/catalog.service';
import { DB } from '../tokens';

export interface ReleaseRulesView {
  releaseAccess: ReleaseAccess;
  requireApproval: boolean;
  releasers: { userId: string; email: string; name: string }[];
}

export interface ReleaseRulesInput {
  releaseAccess: ReleaseAccess;
  requireApproval: boolean;
  releaserIds: string[];
}

type EnvPath = { project: string; app: string; env: EnvName };

/** An environment's release rules: who can release there, and whether deployments need approval. */
@Injectable()
export class ReleaseRulesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  get(ctx: RequestContext, path: EnvPath): Promise<ReleaseRulesView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const env = await resolveEnvironment(tx, ctx, path);
      return read(tx, env.id);
    });
  }

  /**
   * Replaces the rules. Picked developers must be current developers of the organization
   * (`422 validation_failed` on `releaserIds` otherwise), except earlier picks whose role has
   * changed, which are dropped. Picks are kept whatever the access, so switching back to
   * `selected` restores them.
   */
  set(ctx: RequestContext, path: EnvPath, input: ReleaseRulesInput): Promise<ReleaseRulesView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const env = await resolveEnvironment(tx, ctx, path);
      const asked = [...new Set(input.releaserIds)];
      const developers = asked.length
        ? await tx
            .select({ userId: memberships.userId })
            .from(memberships)
            .where(
              and(
                eq(memberships.orgId, ctx.org!.id),
                eq(memberships.role, 'developer'),
                inArray(memberships.userId, asked),
              ),
            )
        : [];
      const stored = await tx
        .select({ userId: environmentReleasers.userId })
        .from(environmentReleasers)
        .where(eq(environmentReleasers.environmentId, env.id));
      const isDeveloper = new Set(developers.map((d) => d.userId));
      const wasPicked = new Set(stored.map((r) => r.userId));
      // A stale pick (someone promoted or demoted since) a page still sends is dropped; anyone
      // else who isn't a developer of the organization is refused.
      if (asked.some((id) => !isDeveloper.has(id) && !wasPicked.has(id))) {
        const message = 'Pick developers of this organization.';
        throw new ApiError('validation_failed', 422, 'The request is not valid.', [
          { path: 'releaserIds', message },
        ]);
      }
      const ids = asked.filter((id) => isDeveloper.has(id)).sort();
      const before = await read(tx, env.id);
      const beforeIds = before.releasers.map((r) => r.userId).sort();
      await tx
        .update(environments)
        .set({ releaseAccess: input.releaseAccess, requireApproval: input.requireApproval })
        .where(eq(environments.id, env.id));
      await tx.delete(environmentReleasers).where(eq(environmentReleasers.environmentId, env.id));
      if (ids.length > 0) {
        await tx
          .insert(environmentReleasers)
          .values(ids.map((userId) => ({ orgId: ctx.org!.id, environmentId: env.id, userId })));
      }
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (before.releaseAccess !== input.releaseAccess) {
        changes.releaseAccess = { from: before.releaseAccess, to: input.releaseAccess };
      }
      if (before.requireApproval !== input.requireApproval) {
        changes.requireApproval = { from: before.requireApproval, to: input.requireApproval };
      }
      if (beforeIds.join() !== ids.join()) changes.releaserIds = { from: beforeIds, to: ids };
      if (Object.keys(changes).length > 0) {
        await audit(tx, ctx, 'release_rules.changed', { type: 'environment', id: env.id }, changes);
      }
      return read(tx, env.id);
    });
  }
}

async function read(tx: Tx, environmentId: string): Promise<ReleaseRulesView> {
  const [env] = await tx
    .select({
      releaseAccess: environments.releaseAccess,
      requireApproval: environments.requireApproval,
    })
    .from(environments)
    .where(eq(environments.id, environmentId));
  const releasers = await tx
    .select({ userId: user.id, email: user.email, name: user.name })
    .from(environmentReleasers)
    .innerJoin(user, eq(user.id, environmentReleasers.userId))
    // Only current developers: a pick whose role changed since no longer counts (D10).
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, environmentReleasers.orgId),
        eq(memberships.userId, environmentReleasers.userId),
        eq(memberships.role, 'developer'),
      ),
    )
    .where(eq(environmentReleasers.environmentId, environmentId))
    .orderBy(user.email);
  return {
    releaseAccess: env!.releaseAccess as ReleaseAccess,
    requireApproval: env!.requireApproval,
    releasers,
  };
}
