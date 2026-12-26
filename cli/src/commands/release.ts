import path from 'node:path';
import type { Command } from 'commander';
import { adapters, type AdapterContext } from '../adapters/index.js';
import type { Platform } from '../core/config.js';
import { describeDeployment, parsePercent, parseTarget, setDeployment } from '../core/deploy.js';
import { CliError } from '../core/errors.js';
import { checkSigner, publish } from '../core/publish.js';
import { appPath, session } from '../core/session.js';
import { loadSigner } from '../core/signing.js';
import { registrations, type Ctx } from '../run.js';

interface ReleaseOpts {
  platform?: Platform;
  deploy?: string;
  rollout?: string;
  message?: string;
  from?: string;
}

export function platformsFor(configured: Platform[], flag?: string): Platform[] {
  if (!flag) return configured;
  if (flag !== 'android' && flag !== 'ios')
    throw new CliError(`Unknown platform "${flag}" (use android or ios).`);
  if (!configured.includes(flag))
    throw new CliError(
      `This app has no ${flag} platform (ota.json platforms: ${configured.join(', ')}).`,
    );
  return [flag];
}

export function adapterContext(
  ctx: Ctx,
  s: { dir: string; config: AdapterContext['config'] },
  from?: string,
): AdapterContext {
  return {
    projectDir: s.dir,
    config: s.config,
    log: (m) => ctx.io.err(m),
    exportDir: from ? path.resolve(ctx.io.cwd, from) : undefined,
    expoConfigFile: ctx.env.OTA_EXPO_CONFIG_FILE
      ? path.resolve(ctx.io.cwd, ctx.env.OTA_EXPO_CONFIG_FILE)
      : undefined,
  };
}

async function release(ctx: Ctx, opts: ReleaseOpts): Promise<number> {
  const s = await session(ctx);
  const base = appPath(s.config);
  const adapter = adapters[s.config.framework];
  const platforms = platformsFor(s.config.platforms, opts.platform);
  const target = opts.deploy ? parseTarget(opts.deploy) : undefined;
  const rollout = opts.rollout ? parsePercent(opts.rollout) : 100;
  if (opts.rollout && !target) throw new CliError('--rollout needs --deploy.');
  if (opts.message !== undefined && opts.message.length > 1000)
    throw new CliError('--message is at most 1000 characters.');

  const signer = loadSigner(ctx.env, s.config, s.dir);
  await checkSigner(s.api, base, signer);

  const committed: { platform: Platform; runtime: string; id: string }[] = [];
  const failed: string[] = [];
  for (const platform of platforms) {
    try {
      const set = await adapter.build(adapterContext(ctx, s, opts.from), platform);
      const r = await publish(s.api, base, adapter, set, signer, opts.message);
      ctx.io.err(
        `${platform}: ${r.files} files (${r.uploaded} uploaded), release ${r.id} (runtime ${set.runtimeVersion})`,
      );
      ctx.io.out(`${platform} ${r.id}`);
      committed.push({ platform, runtime: set.runtimeVersion, id: r.id });
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      ctx.io.err(`${platform}: failed: ${err.message}`);
      failed.push(platform);
    }
  }
  if (failed.length > 0) {
    if (target) {
      ctx.io.err(
        `Nothing was deployed because ${failed.join(', ')} failed.` +
          (committed.length
            ? ` Deploy what committed with: ${committed.map((c) => `ota deploy ${c.id}`).join(' ; ')}`
            : ''),
      );
    }
    return 1;
  }
  if (target) {
    for (const c of committed) {
      const d = await setDeployment(s.api, base, target, c.platform, c.runtime, c.id, rollout);
      ctx.io.err(describeDeployment(target, d));
    }
  }
  return 0;
}

registrations.push((program: Command, action) => {
  program
    .command('release')
    .description('Build, upload, sign and commit a release for each platform')
    .option('--platform <platform>', 'only this platform (android or ios)')
    .option('--deploy <env[/channel]>', 'deploy the releases after they all commit')
    .option('--rollout <percent>', 'rollout for --deploy (1-100, default 100)')
    .option('--message <text>', 'a note stored with the release')
    .option(
      '--from <dir>',
      'use this finished build (expo export / react-native bundle output) instead of building',
    )
    .action(action(async (ctx, opts: ReleaseOpts) => release(ctx, opts)));
});
