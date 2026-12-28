import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/** DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows it. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** A raw Ed25519 public key (base64, 32 bytes) as a key object; throws when it isn't one. */
export function ed25519FromRaw(base64: string): KeyObject {
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== base64) {
    throw new Error('An Ed25519 public key is 32 bytes, base64.');
  }
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

/** The raw 32-byte Ed25519 public key (base64) of a PEM public key. */
export function rawEd25519(pem: string): string {
  const der = createPublicKey(pem).export({ type: 'spki', format: 'der' });
  return der.subarray(der.length - 32).toString('base64');
}

/** Whether `signature` (base64) is a valid Ed25519 signature of `message` by `key`. Never throws. */
export function ed25519Verify(key: KeyObject, message: Buffer, signature: string): boolean {
  try {
    const sig = Buffer.from(signature, 'base64');
    return sig.length === 64 && verify(null, message, key, sig);
  } catch {
    return false;
  }
}
