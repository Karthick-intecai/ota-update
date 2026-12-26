import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import type { EnvName } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Db, Tx } from '../db/client';
import { channels, deployments, environments, releases } from '../db/schema';
import { ApiError, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { resolveApp, resolveEnvironment, type Platform } from '../projects/catalog.service';
import { DB } from '../tokens';

export type DeploymentRow = typeof deployments.$inferSelect;

export interface ChannelPath {
  project: string;
  app: string;
  env: EnvName;
  channel: string;
}

export interface DeploymentView {
  platform: string;
  runtimeVersion: string;
  currentReleaseId: string;
  previousReleaseId: string | null;
  rolloutPercent: number;
  paused: boolean;
  rolledBackAt: string | null;
  updatedAt: string;
}

/** A deployment with the names of its environment and channel (app-wide list). */
export interface AppDeploymentView extends DeploymentView {
  environment: string;
  channel: string;
}

const toView = (d: DeploymentRow): DeploymentView => ({
  platform: d.platform,
  runtimeVersion: d.runtimeVersion,
  currentReleaseId: d.currentReleaseId,
  previousReleaseId: d.previousReleaseId,
  rolloutPercent: d.rolloutPercent,
  paused: d.paused,
  rolledBackAt: d.rolledBackAt?.toISOString() ?? null,
  updatedAt: d.updatedAt.toISOString(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The deployment of a channel for one platform and runtime, or null. */
export async function findDeployment(
  tx: Tx,
  channelId: string,
  platform: string,
  runtimeVersion: string,
  forUpdate = false,
): Promise<DeploymentRow | null> {
  const query = tx
    .select()
    .from(deployments)
    .where(
      and(
        eq(deployments.channelId, channelId),
        eq(deployments.platform, platform),
        eq(deployments.runtimeVersion, runtimeVersion),
      ),
    );
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

/**
 * What a channel serves (spec §6.3): point it at a committed release for a share of devices,
 * pause, or roll back to the build's embedded version with the release's signed rollback command.
 */
@Injectable()
export class DeploymentsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  list(ctx: RequestContext, path: ChannelPath): Promise<DeploymentView[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const { channelId } = await this.resolveChannel(tx, ctx, path);
      const rows = await tx
        .select()
        .from(deployments)
        .where(eq(deployments.channelId, channelId))
        .orderBy(asc(deployments.platform), asc(deployments.runtimeVersion));
      return rows.map(toView);
    });
  }

  /**
   * Every deployment of the app with its environment and channel (spec Phase 2.6 §8.6), sorted by
   * environment, channel, platform, runtime. A CI token sees only environments it can read.
   */
  listForApp(
    ctx: RequestContext,
    path: { project: string; app: string },
  ): Promise<AppDeploymentView[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const rows = await tx
        .select({ d: deployments, environment: environments.name, channel: channels.name })
        .from(deployments)
        .innerJoin(channels, eq(channels.id, deployments.channelId))
        .innerJoin(environments, eq(environments.id, channels.environmentId))
        .where(eq(environments.appId, app.internalId))
        .orderBy(
          asc(environments.name),
          asc(channels.name),
          asc(deployments.platform),
          asc(deployments.runtimeVersion),
        );
      const readable = (env: string) =>
        ctx.principal.kind !== 'ci' ||
        ctx.principal.scopes.some((s) => s.env === env && s.actions.includes('read'));
      return rows
        .filter((r) => readable(r.environment))
        .map((r) => ({ ...toView(r.d), environment: r.environment, channel: r.channel }));
    });
  }

  set(
    ctx: RequestContext,
    path: ChannelPath,
    platform: Platform,
    runtimeVersion: string,
    input: { releaseId: string; rolloutPercent: number },
  ): Promise<DeploymentView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const { channelId, appId } = await this.resolveChannel(tx, ctx, path);
      const release = UUID.test(input.releaseId)
        ? (
            await tx
              .select()
              .from(releases)
              .where(and(eq(releases.id, input.releaseId), eq(releases.appId, appId)))
          )[0]
        : undefined;
      if (
        !release ||
        release.status !== 'committed' ||
        release.platform !== platform ||
        release.runtimeVersion !== runtimeVersion
      ) {
        throw new ApiError(
          'release_not_deployable',
          422,
          'Only a committed release of this app, platform and runtime version can be deployed here.',
          [{ path: 'releaseId', message: 'Is not a committed release for this deployment.' }],
        );
      }
      const existing = await findDeployment(tx, channelId, platform, runtimeVersion, true);
      if (existing?.rollbackSequence != null && release.sequence <= existing.rollbackSequence) {
        throw new ApiError(
          'superseded_by_rollback',
          409,
          'Devices on this deployment already applied a newer rollback and would ignore this release. Re-release it instead.',
        );
      }
      let row: DeploymentRow;
      if (!existing) {
        [row] = (await tx
          .insert(deployments)
          .values({
            orgId: ctx.org!.id,
            channelId,
            platform,
            runtimeVersion,
            currentReleaseId: release.id,
            rolloutPercent: input.rolloutPercent,
          })
          .returning()) as [DeploymentRow];
      } else {
        const same = existing.currentReleaseId === release.id;
        [row] = (await tx
          .update(deployments)
          .set({
            currentReleaseId: release.id,
            previousReleaseId: same ? existing.previousReleaseId : existing.currentReleaseId,
            rolloutPercent: input.rolloutPercent,
            paused: same ? existing.paused : false,
            rolledBackAt: null,
            // Kept: devices that applied that rollback ignore anything at or below it.
            updatedAt: new Date(),
          })
          .where(eq(deployments.id, existing.id))
          .returning()) as [DeploymentRow];
      }
      await audit(
        tx,
        ctx,
        'deployment.set',
        { type: 'deployment', id: row.id },
        {
          currentReleaseId: { from: existing?.currentReleaseId, to: row.currentReleaseId },
          rolloutPercent: { from: existing?.rolloutPercent, to: row.rolloutPercent },
          channel: { to: `${path.env}/${path.channel}` },
        },
      );
      return toView(row);
    });
  }

  update(
    ctx: RequestContext,
    path: ChannelPath,
    platform: Platform,
    runtimeVersion: string,
    input: { rolloutPercent?: number; paused?: boolean },
  ): Promise<DeploymentView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const { channelId } = await this.resolveChannel(tx, ctx, path);
      const existing = await findDeployment(tx, channelId, platform, runtimeVersion, true);
      if (!existing) throw notFound('Nothing is deployed here.');
      const [row] = (await tx
        .update(deployments)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(deployments.id, existing.id))
        .returning()) as [DeploymentRow];
      await audit(
        tx,
        ctx,
        'deployment.update',
        { type: 'deployment', id: row.id },
        {
          ...(input.rolloutPercent !== undefined && {
            rolloutPercent: { from: existing.rolloutPercent, to: row.rolloutPercent },
          }),
          ...(input.paused !== undefined && { paused: { from: existing.paused, to: row.paused } }),
        },
      );
      return toView(row);
    });
  }

  rollback(
    ctx: RequestContext,
    path: ChannelPath,
    platform: Platform,
    runtimeVersion: string,
  ): Promise<DeploymentView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const { channelId } = await this.resolveChannel(tx, ctx, path);
      const existing = await findDeployment(tx, channelId, platform, runtimeVersion, true);
      if (!existing) {
        throw new ApiError('nothing_to_roll_back', 409, 'Nothing is deployed here to roll back.');
      }
      const [current] = await tx
        .select({ sequence: releases.sequence })
        .from(releases)
        .where(eq(releases.id, existing.currentReleaseId));
      const [row] = (await tx
        .update(deployments)
        .set({
          rolledBackAt: new Date(),
          rollbackSequence: current!.sequence + 1,
          updatedAt: new Date(),
        })
        .where(eq(deployments.id, existing.id))
        .returning()) as [DeploymentRow];
      await audit(
        tx,
        ctx,
        'deployment.rollback',
        { type: 'deployment', id: row.id },
        {
          rolledBackAt: { from: existing.rolledBackAt, to: row.rolledBackAt },
          releaseId: { to: row.currentReleaseId },
        },
      );
      return toView(row);
    });
  }

  private async resolveChannel(
    tx: Tx,
    ctx: RequestContext,
    path: ChannelPath,
  ): Promise<{ channelId: string; appId: string }> {
    const env = await resolveEnvironment(tx, ctx, path);
    const [row] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.environmentId, env.id), eq(channels.name, path.channel)));
    if (!row) throw notFound('No such channel.');
    return { channelId: row.id, appId: env.appId };
  }
}
