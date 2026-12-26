import { constants, verify } from 'node:crypto';
import type { z } from 'zod';
import type { DraftFacts, Mismatch, SigningAlgorithm } from './types';

/** Parses `bytes` as JSON against `schema`; a single `body` mismatch when it isn't. */
export function parseJson<T>(
  bytes: Buffer,
  schema: z.ZodType<T>,
): { ok: true; value: T } | { ok: false; mismatches: Mismatch[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, mismatches: [{ field: 'body', message: 'is not valid JSON' }] };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.join('.') || 'body';
    return {
      ok: false,
      mismatches: [{ field: 'body', message: `has the wrong shape at ${where}` }],
    };
  }
  return { ok: true, value: parsed.data };
}

export function verifySignature(
  algorithm: SigningAlgorithm,
  publicKeyPem: string,
  bytes: Buffer,
  signatureB64: string,
): boolean {
  const signature = Buffer.from(signatureB64, 'base64');
  if (signature.length === 0 || signature.toString('base64') !== signatureB64.replace(/\s/g, '')) {
    return false;
  }
  try {
    return algorithm === 'ed25519'
      ? verify(null, bytes, publicKeyPem, signature)
      : verify(
          'sha256',
          bytes,
          { key: publicKeyPem, padding: constants.RSA_PKCS1_PADDING },
          signature,
        );
  } catch {
    return false;
  }
}

/** True when `iso` is a valid time equal to `when` to the millisecond. */
export const sameInstant = (iso: string, when: Date) => {
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t === when.getTime();
};

export const commitTimeOf = (draft: DraftFacts) => new Date(draft.createdAt.getTime() + 1);

export const assetUrl = (draft: DraftFacts, sha256: string) => `${draft.assetBaseUrl}/${sha256}`;

export class Mismatches {
  readonly list: Mismatch[] = [];
  expect(ok: boolean, field: string, message: string): void {
    if (!ok) this.list.push({ field, message });
  }
}
