import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Platform, PocState, StoredUpdate } from './types.ts';

interface ExportMetadata {
  fileMetadata: Partial<
    Record<Platform, { bundle: string; assets: { path: string; ext: string }[] }>
  >;
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Loads one stored update, or null if it doesn't exist or has no bundle for `platform`. */
export async function loadUpdate(
  updatesDir: string,
  runtimeVersion: string,
  id: string,
  platform: Platform,
): Promise<StoredUpdate | null> {
  if (!SAFE_SEGMENT.test(runtimeVersion) || !SAFE_SEGMENT.test(id) || id.startsWith('.'))
    return null;
  const dir = path.resolve(updatesDir, runtimeVersion, id);
  const info = await readJson<{ id: string; createdAt: string }>(path.join(dir, 'update.json'));
  const meta = await readJson<ExportMetadata>(path.join(dir, 'metadata.json'));
  const files = meta?.fileMetadata[platform];
  if (!info || !files) return null;
  const expoConfig =
    (await readJson<Record<string, unknown>>(path.join(dir, 'expoConfig.json'))) ?? {};
  return {
    id: info.id,
    createdAt: info.createdAt,
    runtimeVersion,
    dir,
    launchAsset: files.bundle,
    assets: files.assets,
    expoConfig,
  };
}

/** The update with the greatest createdAt for this runtime version and platform. */
export async function loadLatestUpdate(
  updatesDir: string,
  runtimeVersion: string,
  platform: Platform,
): Promise<StoredUpdate | null> {
  if (!SAFE_SEGMENT.test(runtimeVersion)) return null;
  let ids: string[];
  try {
    ids = await readdir(path.resolve(updatesDir, runtimeVersion));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  let latest: StoredUpdate | null = null;
  for (const id of ids) {
    const u = await loadUpdate(updatesDir, runtimeVersion, id, platform);
    if (u && (!latest || u.createdAt > latest.createdAt)) latest = u;
  }
  return latest;
}

export async function readState(updatesDir: string): Promise<PocState> {
  return (await readJson<PocState>(path.join(updatesDir, 'state.json'))) ?? {};
}
