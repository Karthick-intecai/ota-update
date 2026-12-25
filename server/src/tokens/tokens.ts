import { createHash, randomBytes } from 'node:crypto';

/** Personal tokens last 90 days (spec 5.5), renewed by logging in again. */
export const PAT_LIFETIME_SEC = 90 * 24 * 60 * 60;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** 43 base62 characters carry 256 bits: the spec's 32 bytes of randomness. */
const RANDOM_LENGTH = 43;

/** How tokens are stored: the SHA-256 of the full value, in hex. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * `length` characters drawn uniformly from `alphabet` (at most 256 characters). Random bytes at or
 * above the largest multiple of the alphabet's size are dropped, so no character is favoured.
 */
export function randomString(alphabet: string, length: number): string {
  const below = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < below && out.length < length) out += alphabet[byte % alphabet.length];
    }
  }
  return out;
}

/**
 * A new bearer token (Global Constraints): `ota_pat_` or `ota_ci_` and 43 random base62
 * characters. Only `hash` and `prefix` (the first 8 characters of the value) are stored; `value`
 * is shown once and never kept.
 */
export function mintToken(kind: 'pat' | 'ci'): { value: string; hash: string; prefix: string } {
  const value = `ota_${kind}_${randomString(BASE62, RANDOM_LENGTH)}`;
  return { value, hash: hashToken(value), prefix: value.slice(0, 8) };
}
