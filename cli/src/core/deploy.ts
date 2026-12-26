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

/** Points a channel's platform/runtime at a release. */
export function setDeployment(
  api: Api,
  appPath: string,
  t: Target,
  platform: string,
  runtime: string,
  releaseId: string,
  rolloutPercent: number,
): Promise<DeploymentView> {
  return api.put<DeploymentView>(
    `${deploymentsPath(appPath, t)}/${platform}/${encodeURIComponent(runtime)}`,
    {
      releaseId,
      rolloutPercent,
    },
  );
}
