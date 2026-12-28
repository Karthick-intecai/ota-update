import type { Platform } from './config.js';
import { CliError } from './errors.js';
import type { Api } from './api.js';

export interface Target {
  env: string;
  channel: string;
}

export interface DeploymentView {
  platform: Platform;
  runtimeVersion: string;
  currentReleaseId: string;
  previousReleaseId: string | null;
  rolloutPercent: number;
  paused: boolean;
  rolledBackAt: string | null;
}

/** `production` or `production/beta` (channel defaults to `default`). */
export function parseTarget(value: string): Target {
  const m = /^([^/\s]+)(?:\/([^/\s]+))?$/.exec(value);
  if (!m) throw new CliError(`"${value}" is not <env> or <env>/<channel>.`);
  return { env: m[1]!, channel: m[2] ?? 'default' };
}

export function parsePercent(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 100)
    throw new CliError(`Rollout must be a whole number from 1 to 100, not "${value}".`);
  return n;
}

export const deploymentsPath = (appPath: string, t: Target) =>
  `${appPath}/environments/${encodeURIComponent(t.env)}/channels/${encodeURIComponent(t.channel)}/deployments`;

export const describeTarget = (t: Target, platform: string, runtime: string) =>
  `${t.env}/${t.channel} ${platform} ${runtime}`;

/** One line for a deployment after a change, e.g. `production/default android 1.0.0: <id> at 50%`. */
export function describeDeployment(t: Target, d: DeploymentView): string {
  const where = describeTarget(t, d.platform, d.runtimeVersion);
  if (d.rolledBackAt) return `${where}: rolled back to embedded`;
  return `${where}: ${d.currentReleaseId} at ${d.rolloutPercent}%${d.paused ? ' (paused)' : ''}`;
}

/** What the server answered a deploy: live, or waiting for approval (release rules). */
export type SetResult =
  | { kind: 'live'; deployment: DeploymentView }
  | { kind: 'pending'; requestId: string; approveUrl: string };

interface PendingBody {
  status: 'pending_approval';
  request: { id: string };
  approveUrl: string;
}

/**
 * Points a channel's platform/runtime at a release. Where the environment needs approval and the
 * caller is a developer or a CI token, the server saves a request instead (202).
 */
export async function setDeployment(
  api: Api,
  appPath: string,
  t: Target,
  platform: string,
  runtime: string,
  releaseId: string,
  rolloutPercent: number,
): Promise<SetResult> {
  const body = await api.put<DeploymentView | PendingBody>(
    `${deploymentsPath(appPath, t)}/${platform}/${encodeURIComponent(runtime)}`,
    { releaseId, rolloutPercent },
  );
  if ('status' in body && body.status === 'pending_approval') {
    return { kind: 'pending', requestId: body.request.id, approveUrl: body.approveUrl };
  }
  return { kind: 'live', deployment: body as DeploymentView };
}

/** One line for a deploy's outcome: the deployment, or that it waits for approval. */
export function describeSet(
  t: Target,
  platform: string,
  runtime: string,
  result: SetResult,
): string {
  if (result.kind === 'live') return describeDeployment(t, result.deployment);
  return (
    `${describeTarget(t, platform, runtime)}: waiting for approval (request ${result.requestId}). ` +
    `An owner or admin can approve it at ${result.approveUrl}.`
  );
}
