/**
 * What the direct deployment PUT and an approved request share (release rules spec D6): the
 * deployment view, the "is this release deployable here" check, and making it live.
 */
import { and, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import type { EnvName } from '../authz/principal';
import type { Tx } from '../db/client';
import { deployments, releases } from '../db/schema';
import { ApiError } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import type { Platform } from '../projects/catalog.service';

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

export const toView = (d: DeploymentRow): DeploymentView => ({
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

export type ReleaseRow = typeof releases.$inferSelect;

/** The app's committed release `releaseId` for this platform and runtime, or undefined. */
export async function findDeployable(
  tx: Tx,
  appId: string,
  releaseId: string,
  platform: string,
  runtimeVersion: string,
): Promise<ReleaseRow | undefined> {
  if (!UUID.test(releaseId)) return undefined;
  const [release] = await tx
    .select()
    .from(releases)
    .where(and(eq(releases.id, releaseId), eq(releases.appId, appId)));
  if (
    !release ||
    release.status !== 'committed' ||
    release.platform !== platform ||
    release.runtimeVersion !== runtimeVersion
  ) {
    return undefined;
  }
  return release;
}

/** Points the channel's platform/runtime at `release` and writes `deployment.set`. */
export async function applySet(
  tx: Tx,
  ctx: RequestContext,
  path: { env: EnvName; channel: string },
  channelId: string,
  platform: Platform,
  runtimeVersion: string,
  release: ReleaseRow,
  rolloutPercent: number,
): Promise<DeploymentView> {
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
        rolloutPercent,
      })
      .returning()) as [DeploymentRow];
  } else {
    const same = existing.currentReleaseId === release.id;
    [row] = (await tx
      .update(deployments)
      .set({
        currentReleaseId: release.id,
        previousReleaseId: same ? existing.previousReleaseId : existing.currentReleaseId,
        rolloutPercent,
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
}
