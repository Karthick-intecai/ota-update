import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AdapterContext, FrameworkAdapter, Platform } from '@ota/poc-adapter-api';
import { mapExport } from './map-export.ts';

const run = promisify(execFile);

/** The app's public Expo config: from options.expoConfigFile, else `expo config` in the project. */
async function expoConfig(ctx: AdapterContext): Promise<Record<string, unknown>> {
  const file = ctx.options.expoConfigFile;
  if (typeof file === 'string') return JSON.parse(await readFile(path.resolve(ctx.projectDir, file), 'utf8'));
  const { stdout } = await run('npx', ['expo', 'config', '--json', '--type', 'public'], {
    cwd: ctx.projectDir,
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout) as Record<string, unknown>;
}

function runtimeOf(cfg: Record<string, unknown>): string {
  const rt = cfg.runtimeVersion;
  if (typeof rt !== 'string' || rt.length === 0) {
    throw new Error('runtimeVersion must be a string in the Expo config (runtime policies are not supported in POC 4)');
  }
  return rt;
}

/** Expo: `expo export` output → artifact set; the public Expo config rides along as metadata.expoClient. */
const adapter: FrameworkAdapter = {
  descriptor: { id: 'expo', apiVersion: 1 },

  async resolveRuntimeId(ctx) {
    return runtimeOf(await expoConfig(ctx));
  },

  async build(ctx, platform: Platform) {
    const cfg = await expoConfig(ctx);
    let exportDir = ctx.options.exportDir as string | undefined;
    if (exportDir) {
      exportDir = path.resolve(ctx.projectDir, exportDir);
    } else {
      exportDir = path.join(await mkdtemp(path.join(tmpdir(), 'ota-expo-export-')), 'dist');
      ctx.log(`expo export --platform ${platform}`);
      await run('npx', ['expo', 'export', '--platform', platform, '--output-dir', exportDir], {
        cwd: ctx.projectDir,
        env: process.env,
        maxBuffer: 64 * 1024 * 1024,
      });
    }
    return mapExport(exportDir, cfg, platform, runtimeOf(cfg));
  },
};

export default adapter;
