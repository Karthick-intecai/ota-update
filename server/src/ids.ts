import { randomBytes } from 'node:crypto';

export type PublicIdPrefix =
  'org' | 'prj' | 'app' | 'env' | 'chn' | 'key' | 'cit' | 'pat' | 'inv' | 'dev';

/** RFC 4648 base32 alphabet, lowercase. 32 divides 256, so `byte % 32` is unbiased. */
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const LENGTH = 26; // 130 random bits

/** A public ID such as `org_k3x…`: the prefix names the type, the rest is random. */
export function newPublicId(prefix: PublicIdPrefix): string {
  const bytes = randomBytes(LENGTH);
  let id = `${prefix}_`;
  for (const byte of bytes) id += BASE32[byte % 32];
  return id;
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * An app's ingest key (`oik_` + 32 base62 characters, about 190 random bits). Public and
 * write-only: it can only send crash and error events (spec Phase 3.1 §9). Bytes of 248 and above
 * are skipped so `byte % 62` stays unbiased.
 */
export function newIngestKey(): string {
  let key = 'oik_';
  while (key.length < 36) {
    for (const byte of randomBytes(40)) {
      if (byte < 248 && key.length < 36) key += BASE62[byte % 62];
    }
  }
  return key;
}
