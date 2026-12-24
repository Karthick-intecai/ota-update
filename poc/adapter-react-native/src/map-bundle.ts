import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describeFile, type ArtifactSet, type Platform } from '@ota/poc-adapter-api';

export const LAUNCH_FILE: Record<Platform, string> = { android: 'index.android.bundle', ios: 'main.jsbundle' };

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

/** Turns a `react-native bundle` output folder (bundle already compiled by hermesc) into an artifact set. */
export async function mapBundle(outDir: string, platform: Platform, runtimeId: string): Promise<ArtifactSet> {
  const launch = LAUNCH_FILE[platform];
  const all = await listFiles(outDir);
  if (!all.includes(launch)) throw new Error(`${outDir} has no ${launch}`);
  const files = [await describeFile(path.join(outDir, launch), launch, 'launch', 'application/javascript')];
  for (const rel of all.filter((f) => f !== launch)) files.push(await describeFile(path.join(outDir, rel), rel, 'asset'));
  return { platform, runtimeId, files, metadata: {} };
}
