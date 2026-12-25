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
