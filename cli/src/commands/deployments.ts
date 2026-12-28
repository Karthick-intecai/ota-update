import type { Command } from 'commander';
import { adapters } from '../adapters/index.js';
import type { Platform } from '../core/config.js';
import {
  deploymentsPath,
  describeDeployment,
  describeSet,
  describeTarget,
  parsePercent,
  setDeployment,
  type DeploymentView,
  type Target,
} from '../core/deploy.js';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';
import { appPath, session, type Session } from '../core/session.js';
import { adapterContext, platformsFor } from '../core/context.js';

interface TargetOpts {
  env: string;
  channel: string;
  platform?: Platform;
  runtime?: string;
}

const targetOf = (o: TargetOpts): Target => ({ env: o.env, channel: o.channel });

type Change = (s: Session, path: string, current: DeploymentView) => Promise<DeploymentView>;

/** Applies `change` to each platform's deployment; reports every result; exit 1 if any failed. */
async function forEachDeployment(
  ctx: Ctx,
  opts: TargetOpts,
  change: Change,
  suffix?: (before: DeploymentView) => string,
): Promise<number> {
  const s = await session(ctx);
  const t = targetOf(opts);
  const base = deploymentsPath(appPath(s.config), t);
  const list = await s.api.get<DeploymentView[]>(base);
  let failed = 0;
  for (const platform of platformsFor(s.config.platforms, opts.platform)) {
    let where = `${t.env}/${t.channel} ${platform}`;
    try {
      const runtime =
        opts.runtime ??
        (await adapters[s.config.framework].runtimeVersion(adapterContext(ctx, s), platform));
      where = describeTarget(t, platform, runtime);
      const current = list.find((d) => d.platform === platform && d.runtimeVersion === runtime);
      if (!current) throw new CliError(`Nothing is deployed to ${where}.`);
      const after = await change(s, `${base}/${platform}/${encodeURIComponent(runtime)}`, current);
      ctx.io.out(`${describeDeployment(t, after)}${suffix ? suffix(current) : ''}`);
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      ctx.io.err(
        `error: ${err.message.startsWith('Nothing') ? err.message : `${where}: ${err.message}`}`,
      );
      failed++;
    }
  }
  return failed ? 1 : 0;
}

function targetOptions(cmd: Command): Command {
  return cmd
    .option('--env <env>', 'environment', 'production')
    .option('--channel <channel>', 'channel', 'default')
    .option('--platform <platform>', 'only this platform (default: all in ota.json)')
    .option('--runtime <version>', "runtime version (default: the app's current one)");
}

export const register: Register = (program, action) => {
  program
    .command('deploy <release-id>')
    .description('Point a channel at a release (platform and runtime come from the release)')
    .option('--env <env>', 'environment', 'production')
    .option('--channel <channel>', 'channel', 'default')
    .option('--rollout <percent>', 'percentage of devices (1-100)', '100')
    .action(
      action(async (ctx, id: string, opts: { env: string; channel: string; rollout: string }) => {
        const s = await session(ctx);
        const rollout = parsePercent(opts.rollout);
        const rel = await s.api.get<{ platform: Platform; runtimeVersion: string; status: string }>(
          `${appPath(s.config)}/releases/${encodeURIComponent(id)}`,
        );
        const t = { env: opts.env, channel: opts.channel };
        const r = await setDeployment(
          s.api,
          appPath(s.config),
          t,
          rel.platform,
          rel.runtimeVersion,
          id,
          rollout,
        );
        ctx.io.out(describeSet(t, rel.platform, rel.runtimeVersion, r));
      }),
    );

  targetOptions(
    program.command('rollout <percent>').description('Change the rollout percentage'),
  ).action(
    action(async (ctx, percent: string, opts: TargetOpts) => {
      const n = parsePercent(percent);
      return forEachDeployment(
        ctx,
        opts,
        (s, path) => s.api.patch<DeploymentView>(path, { rolloutPercent: n }),
        (before) => ` (was ${before.rolloutPercent}%)`,
      );
    }),
  );

  targetOptions(
    program.command('pause').description('Stop offering the release to more devices'),
  ).action(
    action(async (ctx, opts: TargetOpts) =>
      forEachDeployment(ctx, opts, (s, path) =>
        s.api.patch<DeploymentView>(path, { paused: true }),
      ),
    ),
  );

  targetOptions(program.command('resume').description('Resume a paused rollout')).action(
    action(async (ctx, opts: TargetOpts) =>
      forEachDeployment(ctx, opts, (s, path) =>
        s.api.patch<DeploymentView>(path, { paused: false }),
      ),
    ),
  );

  targetOptions(
    program
      .command('rollback')
      .description('Send devices back to the build that shipped in the app'),
  ).action(
    action(async (ctx, opts: TargetOpts) =>
      forEachDeployment(ctx, opts, (s, path) => s.api.post<DeploymentView>(`${path}/rollback`, {})),
    ),
  );
};
