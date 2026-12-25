import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/**
 * Signing keys for the key tests, generated in memory with `node:crypto` on first use. Nothing
 * here is written to disk, so no private key is ever committed.
 */

export interface KeyPairPem {
  publicPem: string;
  privatePem: string;
  /** The private key as PKCS#8 DER in base64, with no PEM armour. */
  privateDerBase64: string;
  /** The private key in PKCS#8 PEM encrypted with a passphrase. */
  encryptedPrivatePem: string;
  publicKey: KeyObject;
  privateKey: KeyObject;
}

function pemPair(pair: { publicKey: KeyObject; privateKey: KeyObject }): KeyPairPem {
  return {
    publicPem: pair.publicKey.export({ type: 'spki', format: 'pem' }) as string,
    privatePem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    privateDerBase64: (pair.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).toString(
      'base64',
    ),
    encryptedPrivatePem: pair.privateKey.export({
      type: 'pkcs8',
      format: 'pem',
      cipher: 'aes-256-cbc',
      passphrase: 'fixture-passphrase',
    }) as string,
    ...pair,
  };
}

const memo = <T>(make: () => T): (() => T) => {
  let value: T | undefined;
  return () => (value ??= make());
};

export const ed25519 = memo(() => pemPair(generateKeyPairSync('ed25519')));
export const rsa2048 = memo(() => pemPair(generateKeyPairSync('rsa', { modulusLength: 2048 })));
export const rsa1024 = memo(() => pemPair(generateKeyPairSync('rsa', { modulusLength: 1024 })));

/** A self-signed X.509 v1 certificate (CN=ota-test, SHA-256 with RSA) for an RSA key pair. */
export function selfSignedRsaCertificate(pair: KeyPairPem): string {
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const sha256WithRsa = seq(oid('2a864886f70d01010b'), der(0x05, Buffer.alloc(0)));
  const name = seq(set(seq(oid('550403'), der(0x0c, Buffer.from('ota-test')))));
  const validity = seq(utcTime('250101000000Z'), utcTime('491231235959Z'));
  const tbs = seq(der(0x02, Buffer.from([0x01])), sha256WithRsa, name, validity, name, spki);
  const signature = sign('sha256', tbs, pair.privateKey);
  const cert = seq(tbs, sha256WithRsa, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const body = cert.toString('base64').replace(/.{64}/g, '$&\n');
  return `-----BEGIN CERTIFICATE-----\n${body.trimEnd()}\n-----END CERTIFICATE-----\n`;
}

/** One DER TLV: tag, definite length, content. */
function der(tag: number, content: Buffer): Buffer {
  const n = content.length;
  const length =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, content]);
}

const seq = (...items: Buffer[]) => der(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => der(0x31, Buffer.concat(items));
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const utcTime = (s: string) => der(0x17, Buffer.from(s, 'ascii'));
