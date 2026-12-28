import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { audit } from '../audit/audit';
import type { EnvName } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Config } from '../config';
import type { Db, Tx } from '../db/client';
import {
  channels,
  ciTokens,
  deploymentRequests,
  environments,
  memberships,
  user,
} from '../db/schema';
import { ApiError, forbidden, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import type { Mailer } from '../mail/mailer';
import { resolveApp, type Platform } from '../projects/catalog.service';
import { CONFIG, DB, MAILER } from '../tokens';
import { applySet, findDeployable, type DeploymentView } from './deploy-ops';

/** How long a deployment waits for approval before it expires. */
export const REQUEST_VALID_MS = 7 * 24 * 60 * 60 * 1000;

export type RequestStatus =
  'pending' | 'approved' | 'rejected' | 'cancelled' | 'superseded' | 'expired';

export interface RequestView {
  id: string;
  env: string;
  channel: string;
  platform: string;
  runtimeVersion: string;
  releaseId: string;
  rolloutPercent: number;
  status: RequestStatus;
  requestedBy: { kind: 'user' | 'ci'; id: string; name: string };
  createdAt: string;
  expiresAt: string;
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  reason: string | null;
}

type AppPath = { project: string; app: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const decider = alias(user, 'decider');
const requester = alias(user, 'requester');

const NOT_PENDING = () =>
  new ApiError('request_not_pending', 409, 'This request is no longer waiting for approval.');

/** Who made the request, as stored: a person or a CI token. */
const requesterOf = (ctx: RequestContext) =>
  ctx.principal.kind === 'ci'
    ? { requestedByCiTokenId: ctx.principal.tokenId }
    : { requestedByUserId: ctx.principal.userId };

/**
 * Deployments waiting for approval (release rules spec D4–D8): created when a developer or a CI
 * token deploys where approval is on; approved or rejected by an admin or the owner; cancelled by
 * the person who asked.
 */
@Injectable()
export class RequestsService {
  private readonly logger = new Logger('RequestsService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Saves a request in the caller's transaction, replacing the target's pending one. The caller
   * sends `notifyRequested` after the transaction commits.
   */
  async create(
    tx: Tx,
    ctx: RequestContext,
    target: { channelId: string; platform: Platform; runtimeVersion: string },
    releaseId: string,
    rolloutPercent: number,
  ): Promise<RequestView> {
    const sameTarget = and(
      eq(deploymentRequests.channelId, target.channelId),
      eq(deploymentRequests.platform, target.platform),
      eq(deploymentRequests.runtimeVersion, target.runtimeVersion),
      eq(deploymentRequests.status, 'pending'),
    );
    // One request at a time per target: concurrent deploys queue here instead of both inserting
    // and the second hitting the one-pending index.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`deployment-request:${target.channelId}:${target.platform}:${target.runtimeVersion}`}))`,
    );
    await tx.update(deploymentRequests).set({ status: 'superseded' }).where(sameTarget);
    const [row] = await tx
      .insert(deploymentRequests)
      .values({
        orgId: ctx.org!.id,
        ...target,
        releaseId,
        rolloutPercent,
        ...requesterOf(ctx),
        expiresAt: new Date(Date.now() + REQUEST_VALID_MS),
      })
      .returning({ id: deploymentRequests.id });
    await audit(
      tx,
      ctx,
      'deployment.requested',
      { type: 'deployment_request', id: row!.id },
      { releaseId: { to: releaseId }, rolloutPercent: { to: rolloutPercent } },
    );
    return (await this.views(tx, eq(deploymentRequests.id, row!.id)))[0]!;
  }

  /** Emails the owner and admins about a new request. Never fails the request. */
  async notifyRequested(ctx: RequestContext, path: AppPath, req: RequestView): Promise<void> {
    const approvers = await tenantTx(this.db, ctx, (tx) =>
      tx
        .select({ email: user.email })
        .from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId))
        .where(inArray(memberships.role, ['owner', 'admin'])),
    );
    const text =
      `${req.requestedBy.name} wants to release ${req.releaseId} to ${req.env}/${req.channel} ` +
      `(${req.platform} ${req.runtimeVersion}, ${req.rolloutPercent}%).\n\n` +
      `Approve or reject it: ${this.appLink(ctx, path)}\n`;
    for (const { email } of approvers) {
      await this.mail(email, `Release waiting for approval: ${path.app} → ${req.env}`, text);
    }
  }

  list(ctx: RequestContext, path: AppPath, status: 'pending' | 'all'): Promise<RequestView[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const where =
        status === 'pending'
          ? and(
              eq(environments.appId, app.internalId),
              eq(deploymentRequests.status, 'pending'),
              gt(deploymentRequests.expiresAt, new Date()),
            )
          : eq(environments.appId, app.internalId);
      const views = await this.views(tx, where, 100);
      // A CI token sees only environments it can read, as with deployments.
      if (ctx.principal.kind !== 'ci') return views;
      const scopes = ctx.principal.scopes;
      return views.filter((v) => scopes.some((s) => s.env === v.env && s.actions.includes('read')));
    });
  }

  async approve(ctx: RequestContext, path: AppPath, id: string): Promise<DeploymentView> {
    const { deployment, req } = await tenantTx(this.db, ctx, async (tx) => {
      const row = await this.pending(tx, ctx, path, id);
      if (
        row.requestedByUserId !== null &&
        ctx.principal.kind !== 'ci' &&
        row.requestedByUserId === ctx.principal.userId
      ) {
        throw new ApiError('self_approval', 403, 'Someone else has to approve your own request.');
      }
      const release = await findDeployable(
        tx,
        row.appId,
        row.releaseId,
        row.platform,
        row.runtimeVersion,
      );
      if (!release) {
        throw new ApiError(
          'release_unavailable',
          409,
          'The requested release can no longer be deployed here.',
        );
      }
      const deployment = await applySet(
        tx,
        ctx,
        { env: row.env as EnvName, channel: row.channel },
        row.channelId,
        row.platform as Platform,
        row.runtimeVersion,
        release,
        row.rolloutPercent,
      );
      const req = await this.decide(tx, ctx, row.id, 'approved', null);
      return { deployment, req };
    });
    await this.notifyDecided(ctx, path, req);
    return deployment;
  }

  async reject(
    ctx: RequestContext,
    path: AppPath,
    id: string,
    reason: string | null,
  ): Promise<RequestView> {
    const req = await tenantTx(this.db, ctx, async (tx) => {
      const row = await this.pending(tx, ctx, path, id);
      return this.decide(tx, ctx, row.id, 'rejected', reason);
    });
    await this.notifyDecided(ctx, path, req);
    return req;
  }

  cancel(ctx: RequestContext, path: AppPath, id: string): Promise<RequestView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const row = await this.pending(tx, ctx, path, id);
      if (ctx.principal.kind === 'ci' || row.requestedByUserId !== ctx.principal.userId) {
        throw forbidden('Only the person who asked can cancel this request.');
      }
      await tx
        .update(deploymentRequests)
        .set({ status: 'cancelled', decidedAt: new Date() })
        .where(eq(deploymentRequests.id, row.id));
      await audit(tx, ctx, 'deployment.request_cancelled', {
        type: 'deployment_request',
        id: row.id,
      });
      return (await this.views(tx, eq(deploymentRequests.id, row.id)))[0]!;
    });
  }

  /** The app's request `id`, locked, or 404; 409 unless it is pending and not expired. */
  private async pending(tx: Tx, ctx: RequestContext, path: AppPath, id: string) {
    const app = await resolveApp(tx, ctx, path.project, path.app);
    const [row] = UUID.test(id)
      ? await tx
          .select({
            id: deploymentRequests.id,
            status: deploymentRequests.status,
            expiresAt: deploymentRequests.expiresAt,
            channelId: deploymentRequests.channelId,
            platform: deploymentRequests.platform,
            runtimeVersion: deploymentRequests.runtimeVersion,
            releaseId: deploymentRequests.releaseId,
            rolloutPercent: deploymentRequests.rolloutPercent,
            requestedByUserId: deploymentRequests.requestedByUserId,
            appId: environments.appId,
            env: environments.name,
            channel: channels.name,
          })
          .from(deploymentRequests)
          .innerJoin(channels, eq(channels.id, deploymentRequests.channelId))
          .innerJoin(environments, eq(environments.id, channels.environmentId))
          .where(and(eq(deploymentRequests.id, id), eq(environments.appId, app.internalId)))
          .for('update', { of: deploymentRequests })
      : [];
    if (!row) throw notFound('No such request.');
    if (row.status !== 'pending' || row.expiresAt <= new Date()) throw NOT_PENDING();
    return row;
  }

  private async decide(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    status: 'approved' | 'rejected',
    reason: string | null,
  ): Promise<RequestView> {
    await tx
      .update(deploymentRequests)
      .set({
        status,
        reason,
        decidedAt: new Date(),
        decidedByUserId: ctx.principal.kind === 'ci' ? null : ctx.principal.userId,
      })
      .where(eq(deploymentRequests.id, id));
    await audit(
      tx,
      ctx,
      `deployment.${status}`,
      { type: 'deployment_request', id },
      reason ? { reason: { to: reason } } : undefined,
    );
    return (await this.views(tx, eq(deploymentRequests.id, id)))[0]!;
  }

  /** Tells the person who asked (CI-token requests: nobody). Never fails the decision. */
  private async notifyDecided(ctx: RequestContext, path: AppPath, req: RequestView): Promise<void> {
    if (req.requestedBy.kind !== 'user') return;
    const [found] = await tenantTx(this.db, ctx, (tx) =>
      tx.select({ email: user.email }).from(user).where(eq(user.id, req.requestedBy.id)),
    );
    if (!found) return;
    const word = req.status === 'approved' ? 'approved' : 'rejected';
    const text =
      `Your release ${req.releaseId} to ${req.env}/${req.channel} was ${word}` +
      `${req.decidedBy ? ` by ${req.decidedBy.name}` : ''}.\n` +
      `${req.reason ? `\nReason: ${req.reason}\n` : ''}\n${this.appLink(ctx, path)}\n`;
    const title = word === 'approved' ? 'Release approved' : 'Release rejected';
    await this.mail(found.email, `${title}: ${path.app} → ${req.env}`, text);
  }

  /** The app's dashboard page, where its pending requests are approved. */
  appLink(ctx: RequestContext, path: AppPath): string {
    return `${this.config.dashboardUrl}/o/${ctx.org!.slug}/p/${path.project}/a/${path.app}`;
  }

  private async mail(to: string, subject: string, text: string): Promise<void> {
    try {
      await this.mailer.send({ to, subject, text });
    } catch (err) {
      this.logger.error(
        `Email "${subject}" could not be sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async views(tx: Tx, where: ReturnType<typeof and>, limit = 1): Promise<RequestView[]> {
    const rows = await tx
      .select({
        r: deploymentRequests,
        env: environments.name,
        channel: channels.name,
        requesterName: requester.name,
        requesterEmail: requester.email,
        ciName: ciTokens.name,
        deciderName: decider.name,
      })
      .from(deploymentRequests)
      .innerJoin(channels, eq(channels.id, deploymentRequests.channelId))
      .innerJoin(environments, eq(environments.id, channels.environmentId))
      .leftJoin(requester, eq(requester.id, deploymentRequests.requestedByUserId))
      .leftJoin(ciTokens, eq(ciTokens.id, deploymentRequests.requestedByCiTokenId))
      .leftJoin(decider, eq(decider.id, deploymentRequests.decidedByUserId))
      .where(where)
      .orderBy(desc(deploymentRequests.createdAt))
      .limit(limit);
    const now = new Date();
    return rows.map(({ r, ...x }) => ({
      id: r.id,
      env: x.env,
      channel: x.channel,
      platform: r.platform,
      runtimeVersion: r.runtimeVersion,
      releaseId: r.releaseId,
      rolloutPercent: r.rolloutPercent,
      status: (r.status === 'pending' && r.expiresAt <= now
        ? 'expired'
        : r.status) as RequestStatus,
      requestedBy: r.requestedByUserId
        ? {
            kind: 'user' as const,
            id: r.requestedByUserId,
            name: x.requesterName || x.requesterEmail || 'Someone',
          }
        : { kind: 'ci' as const, id: r.requestedByCiTokenId!, name: x.ciName ?? 'CI token' },
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      decidedBy: r.decidedByUserId
        ? { id: r.decidedByUserId, name: x.deciderName ?? 'Someone' }
        : null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      reason: r.reason,
    }));
  }
}
