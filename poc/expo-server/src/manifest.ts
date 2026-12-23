import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Manifest, ManifestAsset, Platform, StoredUpdate } from './types.ts';

const CONTENT_TYPES: Record<string, string> = {
  js: 'application/javascript',
  hbc: 'application/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  json: 'application/json',
};

export function contentTypeFor(ext: string): string {
  return CONTENT_TYPES[ext.replace(/^\./, '').toLowerCase()] ?? 'application/octet-stream';
}

export function assetUrl(
  baseUrl: string,
  u: StoredUpdate,
  platform: Platform,
  rel: string,
): string {
  const q = new URLSearchParams({
    runtimeVersion: u.runtimeVersion,
    updateId: u.id,
    platform,
    asset: rel,
  });
  return `${baseUrl}/api/assets?${q.toString()}`;
}

async function describe(
  u: StoredUpdate,
  platform: Platform,
  baseUrl: string,
  rel: string,
  contentType: string,
  ext?: string,
): Promise<ManifestAsset> {
  const bytes = await readFile(path.join(u.dir, rel));
  return {
    hash: createHash('sha256').update(bytes).digest('base64url'),
    key: createHash('md5').update(bytes).digest('hex'),
    contentType,
    ...(ext ? { fileExtension: `.${ext}` } : {}),
    url: assetUrl(baseUrl, u, platform, rel),
  };
}

export async function buildManifest(
  u: StoredUpdate,
  platform: Platform,
  baseUrl: string,
): Promise<Manifest> {
  return {
    id: u.id,
    createdAt: u.createdAt,
    runtimeVersion: u.runtimeVersion,
    launchAsset: await describe(u, platform, baseUrl, u.launchAsset, 'application/javascript'),
    assets: await Promise.all(
      u.assets.map((a) => describe(u, platform, baseUrl, a.path, contentTypeFor(a.ext), a.ext)),
    ),
    metadata: {},
    extra: { expoClient: u.expoConfig },
  };
}
