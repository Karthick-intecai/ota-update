import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describeFile, type ArtifactSet, type Platform } from '@ota/poc-adapter-api';

interface ExportMetadata {
  fileMetadata?: Partial<Record<Platform, { bundle: string; assets: { path: string; ext: string }[] }>>;
}

/** Turns an `expo export` output folder into an artifact set for one platform. */
export async function mapExport(
  exportDir: string,
  expoConfig: Record<string, unknown>,
  platform: Platform,
  runtimeId: string,
): Promise<ArtifactSet> {
  let meta: ExportMetadata;
  try {
    meta = JSON.parse(await readFile(path.join(exportDir, 'metadata.json'), 'utf8')) as ExportMetadata;
  } catch (err) {
    throw new Error(`${exportDir}/metadata.json is missing or unreadable: is this an expo export folder?`, { cause: err });
  }
  const fm = meta.fileMetadata?.[platform];
  if (!fm) throw new Error(`${exportDir}/metadata.json has no ${platform} bundle`);
  const files = [await describeFile(path.join(exportDir, fm.bundle), fm.bundle, 'launch', 'application/javascript')];
  for (const a of fm.assets) {
    const name = `assets/${path.basename(a.path)}${a.ext ? `.${a.ext}` : ''}`;
    files.push(await describeFile(path.join(exportDir, a.path), name, 'asset'));
  }
  return { platform, runtimeId, files, metadata: { expoClient: expoConfig } };
}
