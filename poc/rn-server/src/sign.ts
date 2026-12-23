import { createPrivateKey, sign, type KeyObject } from 'node:crypto';

export function loadPrivateKey(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('signing key must be Ed25519');
  return key;
}

/** Ed25519 signature over the exact bytes, base64. */
export function signBytes(bytes: Buffer, key: KeyObject): string {
  return sign(null, bytes, key).toString('base64');
}
