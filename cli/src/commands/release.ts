import { adapters } from '../adapters/index.js';
import type { Platform } from '../core/config.js';
import { describeSet, parsePercent, parseTarget, setDeployment } from '../core/deploy.js';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';
import { checkManagedKey, checkSigner, publish } from '../core/publish.js';
import { appPath, session } from '../core/session.js';
import { loadSigner } from '../core/signing.js';
import { adapterContext, platformsFor } from '../core/context.js';

interface ReleaseOpts {
  platform?: Platform;
  deploy?: string;
  rollout?: string;
  message?: string;
  from?: string;
  runtimeVersion?: string;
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
  const runtime = opts.runtimeVersion;
  if (
    runtime !== undefined &&
    (runtime.trim() !== runtime || runtime.length < 1 || runtime.length > 255)
  )
    throw new CliError(
      '--runtime-version needs 1-255 characters with no spaces at either end (e.g. 1.0.3).',
    );

  const signer = loadSigner(ctx.env, s.config, s.dir);
  let keyId = s.config.signing.keyId;
  if (signer) await checkSigner(s.api, base, signer);
  else keyId = (await checkManagedKey(s.api, base, keyId)).keyId;

  const committed: { platform: Platform; runtime: string; id: string }[] = [];
  const failed: string[] = [];
  for (const platform of platforms) {
    try {
      const actx = adapterContext(ctx, s, opts.from);
      if (runtime !== undefined) {
        // Only the label changes, not the code: say so when the project disagrees.
        const own = await adapter.runtimeVersion(actx, platform).catch(() => undefined);
        if (own !== undefined && own !== runtime)
          ctx.io.err(
            `${platform}: the project says runtime ${own}, but this release is for ${runtime}. ` +
              `Make sure this code was built for ${runtime}.`,
          );
        actx.runtimeVersion = runtime;
      }
      const set = await adapter.build(actx, platform);
      const r = await publish(s.api, base, adapter, set, keyId, signer, opts.message);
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
            ? ` Deploy what committed with: ${committed
                .map(
                  (c) =>
                    `ota deploy ${c.id} --env ${target.env} --channel ${target.channel} --rollout ${rollout}`,
                )
                .join(' ; ')}`
            : ''),
      );
    }
    return 1;
  }
  if (target) {
    for (const c of committed) {
      const r = await setDeployment(s.api, base, target, c.platform, c.runtime, c.id, rollout);
      ctx.io.err(describeSet(target, c.platform, c.runtime, r));
    }
  }
  return 0;
}

export const register: Register = (program, action) => {
  program
    .command('release')
    .description('Build, upload, sign and commit a release for each platform')
    .option('--platform <platform>', 'only this platform (android or ios)')
    .option('--deploy <env[/channel]>', 'deploy the releases after they all commit')
    .option('--rollout <percent>', 'rollout for --deploy (1-100, default 100)')
    .option('--message <text>', 'a note stored with the release')
    .option(
      '--runtime-version <version>',
      "release for phones with this runtime version instead of the project's own",
    )
    .option(
      '--from <dir>',
      'use this finished build (expo export / react-native bundle output) instead of building',
    )
    .action(action(async (ctx, opts: ReleaseOpts) => release(ctx, opts)));
};
