import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CliError } from '../core/errors.js';
import { dependencies, describeFile } from './files.js';
import type { AdapterContext, ArtifactFile, FrameworkAdapter, Platform } from './types.js';

const run = promisify(execFile);

export const LAUNCH_FILE: Record<Platform, string> = {
  android: 'index.android.bundle',
  ios: 'main.jsbundle',
};

/** The runtime the OTA engine reads on Android: `dev.ota.runtimeVersion` meta-data. */
async function androidRuntime(dir: string): Promise<string | undefined> {
  const file = path.join(dir, 'android/app/src/main/AndroidManifest.xml');
  if (!existsSync(file)) return undefined;
  const tag = /<meta-data\b[^>]*android:name="dev\.ota\.runtimeVersion"[^>]*>/.exec(
    await readFile(file, 'utf8'),
  )?.[0];
  return tag ? /android:value="([^"]+)"/.exec(tag)?.[1] : undefined;
}

/** The runtime the OTA engine reads on iOS: `OTARuntimeVersion` in the app's Info.plist. */
async function iosRuntime(dir: string): Promise<string | undefined> {
  const ios = path.join(dir, 'ios');
  if (!existsSync(ios)) return undefined;
  for (const d of await readdir(ios, { withFileTypes: true })) {
    const plist = path.join(ios, d.name, 'Info.plist');
    if (!d.isDirectory() || !existsSync(plist)) continue;
    const m = /<key>OTARuntimeVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(
      await readFile(plist, 'utf8'),
    );
    if (m?.[1]) return m[1];
  }
  return undefined;
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

async function mapBundle(outDir: string, platform: Platform): Promise<ArtifactFile[]> {
  const launch = LAUNCH_FILE[platform];
  if (!existsSync(outDir)) throw new CliError(`${outDir} doesn't exist.`);
  const all = await listFiles(outDir);
  if (!all.includes(launch)) throw new CliError(`${outDir} has no ${launch}.`);
  const files = [
    await describeFile(path.join(outDir, launch), launch, 'launch', 'application/javascript'),
  ];
  for (const rel of all.filter((f) => f !== launch))
    files.push(await describeFile(path.join(outDir, rel), rel, 'asset'));
  return files;
}

/** The Hermes compiler this app's react-native resolves (its bytecode version must match the app). */
function hermesc(dir: string): string {
  try {
    const req = createRequire(path.join(dir, 'package.json'));
    const rn = req.resolve('react-native/package.json');
    const pkg = path.dirname(createRequire(rn).resolve('hermes-compiler/package.json'));
    const bin = path.join(
      pkg,
      'hermesc',
      process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin',
      'hermesc',
    );
    if (existsSync(bin)) return bin;
  } catch {
    // fall through
  }
  throw new CliError(`Can't find the Hermes compiler for ${dir} (is react-native installed?).`);
}

/** Bare React Native: `react-native bundle` + the app's own hermesc; the description is native-v1. */
export const reactNativeAdapter: FrameworkAdapter = {
  id: 'react-native',
  protocol: 'native-v1',
  keyAlgorithm: 'ed25519',

  async detect(dir) {
    return 'react-native' in (await dependencies(dir));
  },

  async runtimeVersion(ctx: AdapterContext, platform: Platform) {
    if (ctx.config.runtimeVersion) return ctx.config.runtimeVersion;
    const rt =
      platform === 'android'
        ? await androidRuntime(ctx.projectDir)
        : await iosRuntime(ctx.projectDir);
    if (rt) return rt;
    throw new CliError(
      `No runtime version for ${platform}: set "runtimeVersion" in ota.json, or add ` +
        (platform === 'android'
          ? 'dev.ota.runtimeVersion meta-data to AndroidManifest.xml.'
          : 'OTARuntimeVersion to the app Info.plist.'),
    );
  },

  async build(ctx, platform) {
    const runtimeVersion = await reactNativeAdapter.runtimeVersion(ctx, platform);
    if (ctx.exportDir)
      return {
        platform,
        runtimeVersion,
        files: await mapBundle(ctx.exportDir, platform),
        metadata: {},
      };
    const work = await mkdtemp(path.join(tmpdir(), 'ota-rn-bundle-'));
    const out = path.join(work, 'out');
    const js = path.join(work, 'bundle.js');
    ctx.log(`react-native bundle --platform ${platform}`);
    try {
      await run(
        'npx',
        [
          'react-native',
          'bundle',
          '--platform',
          platform,
          '--dev',
          'false',
          '--minify',
          'false',
          '--entry-file',
          'index.js',
          '--bundle-output',
          js,
          '--assets-dest',
          out,
        ],
        { cwd: ctx.projectDir, maxBuffer: 64 * 1024 * 1024 },
      );
      ctx.log('hermesc -emit-binary -O');
      await run(hermesc(ctx.projectDir), [
        '-emit-binary',
        '-O',
        '-out',
        path.join(out, LAUNCH_FILE[platform]),
        js,
      ]);
    } catch (err) {
      if (err instanceof CliError) throw err;
      throw new CliError(`Bundling failed: ${(err as Error).message}`);
    }
    return { platform, runtimeVersion, files: await mapBundle(out, platform), metadata: {} };
  },

  describe(d, set) {
    const file = (f: ArtifactFile) => ({
      path: f.path,
      sha256: f.sha256,
      size: f.size,
      url: `${d.assetBaseUrl}/${f.sha256}`,
    });
    const launch = set.files.find((f) => f.role === 'launch')!;
    const description = {
      id: d.releaseId,
      createdAt: d.createdAt,
      runtimeVersion: d.runtimeVersion,
      platform: d.platform,
      sequence: d.sequence,
      launchAsset: file(launch),
      assets: set.files.filter((f) => f.role === 'asset').map(file),
    };
    const rollback = {
      type: 'rollBackToEmbedded',
      id: d.releaseId,
      sequence: d.rollbackSequence,
      commitTime: d.rollbackCommitTime,
      runtimeVersion: d.runtimeVersion,
      platform: d.platform,
    };
    return {
      description: Buffer.from(JSON.stringify(description)),
      rollback: Buffer.from(JSON.stringify(rollback)),
    };
  },
};
