import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CliError } from '../core/errors.js';
import type { ArtifactFile } from './types.js';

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

export function contentTypeFor(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

export async function describeFile(
  localPath: string,
  releasePath: string,
  role: ArtifactFile['role'],
  contentType?: string,
): Promise<ArtifactFile> {
  const bytes = await readFile(localPath);
  return {
    role,
    path: releasePath,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    contentType: contentType ?? contentTypeFor(releasePath),
    localPath,
  };
}

/** The app's package.json dependencies (dependencies + devDependencies), or {} if none. */
export async function dependencies(projectDir: string): Promise<Record<string, string>> {
  const file = path.join(projectDir, 'package.json');
  if (!existsSync(file)) return {};
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(await readFile(file, 'utf8')) as typeof pkg;
  } catch {
    throw new CliError(`${file} is not valid JSON.`);
  }
  return { ...pkg.devDependencies, ...pkg.dependencies };
}
