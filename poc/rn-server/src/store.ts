import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Manifest, Platform, PocState, StoredUpdate } from './types.ts';

export const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function isSafeSegment(s: string): boolean {
  return SAFE_SEGMENT.test(s) && !s.startsWith('.');
}

/** Loads one platform's update, or null if missing. Layout: <updatesDir>/<rv>/<id>/<platform>/manifest.json */
export async function loadUpdate(
  updatesDir: string,
  runtimeVersion: string,
  id: string,
  platform: Platform,
): Promise<StoredUpdate | null> {
  if (!isSafeSegment(runtimeVersion) || !isSafeSegment(id)) return null;
  const dir = path.resolve(updatesDir, runtimeVersion, id, platform);
  try {
    const manifestBytes = await readFile(path.join(dir, 'manifest.json'));
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as Manifest;
    return { manifest, manifestBytes, dir };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** The update with the greatest createdAt for (runtime, platform), or null. */
export async function loadLatestUpdate(
  updatesDir: string,
  runtimeVersion: string,
  platform: Platform,
): Promise<StoredUpdate | null> {
  if (!isSafeSegment(runtimeVersion)) return null;
  let ids: string[];
  try {
    ids = await readdir(path.join(updatesDir, runtimeVersion));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  let latest: StoredUpdate | null = null;
  for (const id of ids) {
    const u = await loadUpdate(updatesDir, runtimeVersion, id, platform);
    if (u && (!latest || Date.parse(u.manifest.createdAt) > Date.parse(latest.manifest.createdAt)))
      latest = u;
  }
  return latest;
}

export async function readState(updatesDir: string): Promise<PocState> {
  try {
    return JSON.parse(await readFile(path.join(updatesDir, 'state.json'), 'utf8')) as PocState;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
}
