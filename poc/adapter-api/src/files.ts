import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ArtifactFile, ArtifactRole } from './types.ts';

const CONTENT_TYPES: Record<string, string> = {
  js: 'application/javascript',
  hbc: 'application/javascript',
  bundle: 'application/javascript',
  jsbundle: 'application/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  json: 'application/json',
  html: 'text/html',
  css: 'text/css',
};

/** Extension of the last path segment, without the dot, lowercased; '' when there is none. */
export function extensionOf(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function contentTypeFor(p: string): string {
  return CONTENT_TYPES[extensionOf(p)] ?? 'application/octet-stream';
}

export async function describeFile(
  localPath: string,
  path: string,
  role: ArtifactRole,
  contentType?: string,
): Promise<ArtifactFile> {
  const bytes = await readFile(localPath);
  return {
    role,
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    contentType: contentType ?? contentTypeFor(path),
    localPath,
  };
}
