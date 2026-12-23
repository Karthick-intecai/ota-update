import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FIXTURE_UPDATES = fileURLToPath(new URL('./fixtures/updates', import.meta.url));
export const ID1 = '11111111-1111-4111-8111-111111111111';
export const ID2 = '22222222-2222-4222-8222-222222222222';
export const BASE_URL = 'http://test.local:4100';

export function fixtureFile(id: string, rel: string): Buffer {
  return readFileSync(`${FIXTURE_UPDATES}/poc-1/${id}/${rel}`);
}

export function b64urlSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('base64url');
}

export interface Part {
  name: string;
  headers: Record<string, string>;
  body: string;
}

/** Minimal multipart/mixed parser for tests. */
export function parseMultipart(contentType: string, body: string): Part[] {
  const m = /boundary=([^;]+)/.exec(contentType);
  if (!m?.[1]) throw new Error(`no boundary in ${contentType}`);
  const boundary = m[1].replace(/^"|"$/g, '');
  const parts: Part[] = [];
  for (const chunk of body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break;
    const sep = chunk.indexOf('\r\n\r\n');
    const head = chunk.slice(2, sep);
    const partBody = chunk.slice(sep + 4).replace(/\r\n$/, '');
    const headers: Record<string, string> = {};
    for (const line of head.split('\r\n')) {
      const i = line.indexOf(':');
      headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const name = /name="([^"]+)"/.exec(headers['content-disposition'] ?? '')?.[1] ?? '';
    parts.push({ name, headers, body: partBody });
  }
  return parts;
}

export const manifestHeaders = (extra: Record<string, string> = {}) => ({
  'expo-protocol-version': '1',
  'expo-platform': 'android',
  'expo-runtime-version': 'poc-1',
  accept: 'multipart/mixed',
  ...extra,
});
