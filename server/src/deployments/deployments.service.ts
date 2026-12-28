import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { tenantTx } from '../authz/tenant';
import type { Db, Tx } from '../db/client';
import { channels, deployments, environments, releases } from '../db/schema';
import { ApiError, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { resolveApp, resolveEnvironment, type Platform } from '../projects/catalog.service';
import { DB } from '../tokens';
import {
  applySet,
  findDeployable,
  findDeployment,
  toView,
  type AppDeploymentView,
  type ChannelPath,
  type DeploymentRow,
  type DeploymentView,
} from './deploy-ops';
import { RequestsService, type RequestView } from './requests.service';

export type { AppDeploymentView, ChannelPath, DeploymentRow, DeploymentView };
export { findDeployment };

/** A direct deployment, or a request waiting for approval. */
export type SetResult =
  | { kind: 'live'; deployment: DeploymentView }
  | { kind: 'pending'; request: RequestView; approveUrl: string };

/**
 * What a channel serves (spec §6.3): point it at a committed release for a share of devices,
 * pause, or roll back to the build's embedded version with the release's signed rollback command.
 */
@Injectable()
export class DeploymentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RequestsService) private readonly requests: RequestsService,
  ) {}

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

  /**
   * Points the channel at a release (live), or, where approval is on and the caller is a
   * developer or a CI token, saves a request for an admin or the owner to approve (release rules).
   */
  async set(
    ctx: RequestContext,
    path: ChannelPath,
    platform: Platform,
    runtimeVersion: string,
    input: { releaseId: string; rolloutPercent: number },
  ): Promise<SetResult> {
    const result = await tenantTx(this.db, ctx, async (tx): Promise<SetResult> => {
      const { channelId, appId, requireApproval } = await this.resolveChannel(tx, ctx, path);
      const release = await findDeployable(tx, appId, input.releaseId, platform, runtimeVersion);
      if (!release) {
        throw new ApiError(
          'release_not_deployable',
          422,
          'Only a committed release of this app, platform and runtime version can be deployed here.',
          [{ path: 'releaseId', message: 'Is not a committed release for this deployment.' }],
        );
      }
      const gated =
        requireApproval && (ctx.principal.kind === 'ci' || ctx.org?.role === 'developer');
      if (gated) {
        const request = await this.requests.create(
          tx,
          ctx,
          { channelId, platform, runtimeVersion },
          release.id,
          input.rolloutPercent,
        );
        return { kind: 'pending', request, approveUrl: this.requests.appLink(ctx, path) };
      }
      const deployment = await applySet(
        tx,
        ctx,
        path,
        channelId,
        platform,
        runtimeVersion,
        release,
        input.rolloutPercent,
      );
      return { kind: 'live', deployment };
    });
    if (result.kind === 'pending') await this.requests.notifyRequested(ctx, path, result.request);
    return result;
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
  ): Promise<{ channelId: string; appId: string; requireApproval: boolean }> {
    const env = await resolveEnvironment(tx, ctx, path);
    const [row] = await tx
      .select({ id: channels.id, requireApproval: environments.requireApproval })
      .from(channels)
      .innerJoin(environments, eq(environments.id, channels.environmentId))
      .where(and(eq(channels.environmentId, env.id), eq(channels.name, path.channel)));
    if (!row) throw notFound('No such channel.');
    return { channelId: row.id, appId: env.appId, requireApproval: row.requireApproval };
  }
}
