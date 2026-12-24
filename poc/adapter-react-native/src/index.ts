import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AdapterContext, FrameworkAdapter, Platform } from '@ota/poc-adapter-api';
import { LAUNCH_FILE, mapBundle } from './map-bundle.ts';

const run = promisify(execFile);

async function androidRuntime(projectDir: string): Promise<string> {
  const file = path.join(projectDir, 'android/app/src/main/AndroidManifest.xml');
  const xml = existsSync(file) ? await readFile(file, 'utf8') : '';
  const tag = /<meta-data\b[^>]*android:name="dev\.ota\.runtimeVersion"[^>]*>/.exec(xml)?.[0];
  const value = tag ? /android:value="([^"]+)"/.exec(tag)?.[1] : undefined;
  if (!value) throw new Error(`no dev.ota.runtimeVersion meta-data in ${file}`);
  return value;
}

async function iosRuntime(projectDir: string): Promise<string> {
  const ios = path.join(projectDir, 'ios');
  const dirs = existsSync(ios) ? await readdir(ios, { withFileTypes: true }) : [];
  for (const d of dirs) {
    const plist = path.join(ios, d.name, 'Info.plist');
    if (!d.isDirectory() || !existsSync(plist)) continue;
    const m = /<key>OTARuntimeVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(await readFile(plist, 'utf8'));
    if (m?.[1]) return m[1];
  }
  throw new Error(`no OTARuntimeVersion in ${ios}/*/Info.plist`);
}

/** The Hermes compiler this app's react-native resolves (the bytecode version must match). */
function hermesc(projectDir: string): string {
  const req = createRequire(path.join(projectDir, 'package.json'));
  const rn = req.resolve('react-native/package.json');
  const pkg = path.dirname(createRequire(rn).resolve('hermes-compiler/package.json'));
  const bin = path.join(pkg, 'hermesc', process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin', 'hermesc');
  if (!existsSync(bin)) throw new Error(`hermesc not found at ${bin}`);
  return bin;
}

/** Bare React Native: `react-native bundle` + the app's own hermesc, as POC 2's publish script. */
const adapter: FrameworkAdapter = {
  descriptor: { id: 'react-native', apiVersion: 1 },

  resolveRuntimeId(ctx: AdapterContext, platform: Platform) {
    return platform === 'android' ? androidRuntime(ctx.projectDir) : iosRuntime(ctx.projectDir);
  },

  async build(ctx, platform) {
    const runtimeId = await adapter.resolveRuntimeId(ctx, platform);
    const given = ctx.options.bundleDir as string | undefined;
    if (given) return mapBundle(path.resolve(ctx.projectDir, given), platform, runtimeId);

    const work = await mkdtemp(path.join(tmpdir(), 'ota-rn-bundle-'));
    const out = path.join(work, 'out');
    const js = path.join(work, 'bundle.js');
    ctx.log(`react-native bundle --platform ${platform}`);
    await run(
      'npx',
      ['react-native', 'bundle', '--platform', platform, '--dev', 'false', '--minify', 'false',
        '--entry-file', 'index.js', '--bundle-output', js, '--assets-dest', out],
      { cwd: ctx.projectDir, env: process.env, maxBuffer: 64 * 1024 * 1024 },
    );
    ctx.log('hermesc -emit-binary -O');
    await run(hermesc(ctx.projectDir), ['-emit-binary', '-O', '-out', path.join(out, LAUNCH_FILE[platform]), js]);
    return mapBundle(out, platform, runtimeId);
  },
};

export default adapter;
