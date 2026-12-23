import { sign } from 'node:crypto';

/** RSA PKCS#1 v1.5 SHA-256 signature over the exact body bytes, base64-encoded. */
export function signBody(body: string, privateKeyPem: string): string {
  return sign('sha256', Buffer.from(body, 'utf8'), privateKeyPem).toString('base64');
}

/** The `expo-signature` part header (a structured-field dictionary). */
export function signatureHeader(sigB64: string, keyid = 'main'): string {
  return `sig="${sigB64}", keyid="${keyid}"`;
}
