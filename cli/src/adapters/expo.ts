import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CliError } from '../core/errors.js';
import { dependencies, describeFile } from './files.js';
import type { AdapterContext, ArtifactFile, FrameworkAdapter, Platform } from './types.js';

const run = promisify(execFile);

interface ExportMetadata {
  fileMetadata?: Partial<
    Record<Platform, { bundle: string; assets: { path: string; ext: string }[] }>
  >;
}

/**
 * The Expo config: OTA_EXPO_CONFIG_FILE, else `expo config --json --type <type>`. `public` is what
 * goes into manifests; `prebuild` also has updates.codeSigningCertificate/-Metadata (doctor).
 */
export async function expoConfig(
  ctx: AdapterContext,
  type: 'public' | 'prebuild' = 'public',
): Promise<Record<string, unknown>> {
  if (ctx.expoConfigFile) {
    try {
      return JSON.parse(await readFile(ctx.expoConfigFile, 'utf8')) as Record<string, unknown>;
    } catch (err) {
      throw new CliError(
        `Can't read OTA_EXPO_CONFIG_FILE ${ctx.expoConfigFile}: ${(err as Error).message}`,
      );
    }
  }
  try {
    const { stdout } = await run('npx', ['expo', 'config', '--json', '--type', type], {
      cwd: ctx.projectDir,
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (err) {
    throw new CliError(
      `\`npx expo config\` failed in ${ctx.projectDir}: ${(err as Error).message}`,
    );
  }
}

function runtimeOf(cfg: Record<string, unknown>): string {
  const rt = cfg.runtimeVersion;
  if (typeof rt === 'string' && rt.length > 0) return rt;
  throw new CliError(
    'Expo runtimeVersion must be a plain string: set runtimeVersion to a string in app.json / app.config ' +
      '(e.g. "1.0.0"), or pass `ota release --runtime-version <version>`. Runtime policies like ' +
      '{ "policy": "appVersion" } are not read yet.',
  );
}

async function mapExport(exportDir: string, platform: Platform): Promise<ArtifactFile[]> {
  let meta: ExportMetadata;
  try {
    meta = JSON.parse(
      await readFile(path.join(exportDir, 'metadata.json'), 'utf8'),
    ) as ExportMetadata;
  } catch {
    throw new CliError(`${exportDir}/metadata.json is missing: is this an \`expo export\` folder?`);
  }
  const fm = meta.fileMetadata?.[platform];
  if (!fm)
    throw new CliError(
      `${exportDir} has no ${platform} bundle (run expo export --platform ${platform}).`,
    );
  const files = [
    await describeFile(
      path.join(exportDir, fm.bundle),
      fm.bundle,
      'launch',
      'application/javascript',
    ),
  ];
  for (const a of fm.assets) {
    const name = `assets/${path.basename(a.path)}${a.ext ? `.${a.ext}` : ''}`;
    files.push(await describeFile(path.join(exportDir, a.path), name, 'asset'));
  }
  return files;
}

const b64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');

/** Expo: `expo export` output; the description is the Expo protocol v1 manifest. */
export const expoAdapter: FrameworkAdapter = {
  id: 'expo',
  protocol: 'expo-updates-v1',
  keyAlgorithm: 'rsa-v1_5-sha256',

  async detect(dir) {
    return 'expo' in (await dependencies(dir));
  },

  async runtimeVersion(ctx) {
    return runtimeOf(await expoConfig(ctx));
  },

  async build(ctx, platform) {
    const cfg = await expoConfig(ctx);
    const runtimeVersion = ctx.runtimeVersion ?? runtimeOf(cfg);
    let exportDir = ctx.exportDir;
    if (!exportDir) {
      exportDir = path.join(await mkdtemp(path.join(tmpdir(), 'ota-expo-export-')), 'dist');
      ctx.log(`expo export --platform ${platform}`);
      try {
        await run('npx', ['expo', 'export', '--platform', platform, '--output-dir', exportDir], {
          cwd: ctx.projectDir,
          maxBuffer: 64 * 1024 * 1024,
        });
      } catch (err) {
        throw new CliError(`\`npx expo export\` failed: ${(err as Error).message}`);
      }
    }
    return {
      platform,
      runtimeVersion,
      files: await mapExport(exportDir, platform),
      metadata: { expoClient: cfg },
    };
  },

  describe(d, set) {
    const asset = (f: ArtifactFile) => ({
      hash: b64url(f.sha256),
      key: f.sha256,
      contentType: f.contentType,
      fileExtension: path.extname(f.path) || undefined,
      url: `${d.assetBaseUrl}/${f.sha256}`,
    });
    const launch = set.files.find((f) => f.role === 'launch')!;
    const description = {
      id: d.releaseId,
      createdAt: d.createdAt,
      runtimeVersion: d.runtimeVersion,
      launchAsset: asset(launch),
      assets: set.files.filter((f) => f.role === 'asset').map(asset),
      metadata: {},
      extra: { expoClient: set.metadata.expoClient ?? {} },
    };
    const rollback = {
      type: 'rollBackToEmbedded',
      parameters: { commitTime: d.rollbackCommitTime },
    };
    return {
      description: Buffer.from(JSON.stringify(description)),
      rollback: Buffer.from(JSON.stringify(rollback)),
    };
  },
};
