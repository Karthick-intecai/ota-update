import { X509Certificate, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { ApiError } from '../http/api-error';

export type KeyAlgorithm = 'ed25519' | 'rsa-v1_5-sha256';

/** Larger input is refused before any parsing. */
const MAX_INPUT_BYTES = 16 * 1024;
const MIN_RSA_BITS = 2048;
/** One PEM certificate block and nothing else (checked on the trimmed input). */
const SINGLE_CERTIFICATE =
  /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/;

/** The `asymmetricKeyType` each algorithm needs; `rsa-pss` keys can't sign PKCS#1 v1.5. */
const KEY_TYPE: Record<KeyAlgorithm, string> = { ed25519: 'ed25519', 'rsa-v1_5-sha256': 'rsa' };

const reject = (code: string, message: string) => new ApiError(code, 422, message);

/**
 * Checks that `input` is a public key of `algorithm` (spec 5.6) and returns the PEM to store: the
 * key as SPKI PEM, or for RSA a single PEM X.509 certificate block as given (trimmed, one trailing
 * newline); anything around the certificate is `invalid_key`. Anything that parses as a
 * private key is `private_key_rejected`, whichever algorithm was asked for. Error messages never
 * echo the input.
 */
export function parsePublicKey(input: string, algorithm: KeyAlgorithm): { pem: string } {
  if (Buffer.byteLength(input) > MAX_INPUT_BYTES) {
    throw reject('invalid_key', 'The key is larger than 16 KB; send a single public key PEM.');
  }
  if (looksPrivate(input)) {
    throw reject(
      'private_key_rejected',
      'This is a private key. Never upload it: send only the public key, for example from `ota keys init`.',
    );
  }
  const text = input.trim();

  if (text.includes('-----BEGIN CERTIFICATE-----')) {
    if (algorithm !== 'rsa-v1_5-sha256') {
      throw reject('invalid_key', 'Certificates are accepted for rsa-v1_5-sha256 keys only.');
    }
    // X509Certificate reads the first certificate and ignores anything around it, so the input
    // must be exactly one block: what is stored is then exactly what was validated.
    if (!SINGLE_CERTIFICATE.test(text)) {
      throw reject('invalid_key', 'Send exactly one PEM certificate and nothing else.');
    }
    let cert: X509Certificate;
    try {
      cert = new X509Certificate(text);
    } catch {
      throw reject('invalid_key', 'The certificate could not be read.');
    }
    checkKey(cert.publicKey, algorithm);
    return { pem: `${text}\n` };
  }

  let key: KeyObject;
  try {
    key = createPublicKey(text);
  } catch {
    throw reject('invalid_key', 'This is not a public key PEM.');
  }
  checkKey(key, algorithm);
  return { pem: key.export({ type: 'spki', format: 'pem' }) as string };
}

function checkKey(key: KeyObject, algorithm: KeyAlgorithm): void {
  if (key.asymmetricKeyType !== KEY_TYPE[algorithm]) {
    throw reject('wrong_algorithm', `This is not an ${algorithm} public key.`);
  }
  const bits = key.asymmetricKeyDetails?.modulusLength;
  if (algorithm === 'rsa-v1_5-sha256' && (bits === undefined || bits < MIN_RSA_BITS)) {
    throw reject('rsa_too_small', `RSA keys must be at least ${MIN_RSA_BITS} bits.`);
  }
}

/**
 * Whether the input is a private key in any PEM form (PKCS#8, encrypted PKCS#8, PKCS#1, SEC1,
 * OpenSSH, or a private key pasted after a certificate), or bare base64 DER in PKCS#8, PKCS#1 or
 * SEC1. `createPublicKey` would quietly derive a public key from a private one, so this runs first.
 */
function looksPrivate(input: string): boolean {
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(input)) return true;
  if (input.includes('-----BEGIN ')) {
    return parses(() => createPrivateKey(input));
  }
  const compact = input.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return false;
  const der = Buffer.from(compact, 'base64');
  return (['pkcs8', 'pkcs1', 'sec1'] as const).some((type) =>
    parses(() => createPrivateKey({ key: der, format: 'der', type })),
  );
}

function parses(fn: () => unknown): boolean {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}
