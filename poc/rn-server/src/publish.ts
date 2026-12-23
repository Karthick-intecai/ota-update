import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PLATFORMS, type Manifest, type ManifestFile, type Platform } from './types.ts';

const LAUNCH_ASSET: Record<Platform, string> = { android: 'index.android.bundle', ios: 'main.jsbundle' };

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

async function describe(dir: string, rel: string): Promise<ManifestFile> {
  const bytes = await readFile(path.join(dir, rel));
  return { path: rel, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
}

export interface PublishOptions {
  /** Output of `react-native bundle` for one platform, with the bundle already compiled by hermesc. */
  exportDir: string;
  platform: Platform;
  updatesDir: string;
  runtimeVersion: string;
  id?: string;
  now?: Date;
}

/** Copies an export into updates/<rv>/<id>/<platform>/ and writes its manifest. Returns the id. */
export async function publishUpdate(o: PublishOptions): Promise<string> {
  const id = o.id ?? randomUUID();
  const dest = path.join(o.updatesDir, o.runtimeVersion, id, o.platform);
  await mkdir(dest, { recursive: true });
  await cp(o.exportDir, dest, { recursive: true });
  const files = (await listFiles(dest)).filter((f) => f !== 'manifest.json');
  const launch = LAUNCH_ASSET[o.platform];
  if (!files.includes(launch)) throw new Error(`export has no ${launch}`);
  const manifest: Manifest = {
    id,
    createdAt: (o.now ?? new Date()).toISOString(),
    runtimeVersion: o.runtimeVersion,
    platform: o.platform,
    launchAsset: await describe(dest, launch),
    assets: await Promise.all(files.filter((f) => f !== launch).map((f) => describe(dest, f))),
  };
  await writeFile(path.join(dest, 'manifest.json'), JSON.stringify(manifest));
  return id;
}

/** Re-signs an existing update under a fresh id and createdAt, for every platform it has. No Metro. */
export async function republish(o: {
  updatesDir: string;
  runtimeVersion: string;
  sourceId: string;
  now?: Date;
}): Promise<string> {
  const id = randomUUID();
  const src = path.join(o.updatesDir, o.runtimeVersion, o.sourceId);
  for (const platform of PLATFORMS) {
    const from = path.join(src, platform);
    let manifest: Manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(from, 'manifest.json'), 'utf8')) as Manifest;
    } catch {
      continue;
    }
    const to = path.join(o.updatesDir, o.runtimeVersion, id, platform);
    await mkdir(to, { recursive: true });
    await cp(from, to, { recursive: true });
    const now = o.now ?? new Date(Math.max(Date.now(), Date.parse(manifest.createdAt) + 1));
    await writeFile(path.join(to, 'manifest.json'), JSON.stringify({ ...manifest, id, createdAt: now.toISOString() }));
  }
  return id;
}

// CLI: node src/publish.ts <exportDir> <platform> <updatesDir> <runtimeVersion> [id]
//      node src/publish.ts --republish <updatesDir> <runtimeVersion> <sourceId>
if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const id =
    a[0] === '--republish'
      ? await republish({ updatesDir: a[1]!, runtimeVersion: a[2]!, sourceId: a[3]! })
      : await publishUpdate({ exportDir: a[0]!, platform: a[1] as Platform, updatesDir: a[2]!, runtimeVersion: a[3]!, id: a[4] });
  console.log(id);
}
