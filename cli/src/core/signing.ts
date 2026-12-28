import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  convertCertificateToCertificatePEM,
  convertKeyPairPEMToKeyPair,
  generateSelfSignedCodeSigningCertificate,
} from '@expo/code-signing-certificates';
import type { Framework, OtaConfig } from './config.js';
import { CliError } from './errors.js';

export type KeyAlgorithm = 'ed25519' | 'rsa-v1_5-sha256';

export const algorithmFor = (framework: Framework): KeyAlgorithm =>
  framework === 'expo' ? 'rsa-v1_5-sha256' : 'ed25519';

/** Project-relative key file paths for a key id (spec §6.6.6). */
export function keyPaths(keyId: string): {
  privateKey: string;
  publicKey: string;
  certificate: string;
} {
  return {
    privateKey: `keys/ota-${keyId}-private.pem`,
    publicKey: `keys/ota-${keyId}-public.pem`,
    certificate: `keys/ota-${keyId}-certificate.pem`,
  };
}

/** A new key pair: Ed25519 (React Native) or RSA-2048 with a 10-year self-signed certificate (Expo). */
export function generateKeys(
  framework: Framework,
  commonName: string,
): { privatePem: string; publicPem: string; certificatePem?: string } {
  if (framework === 'react-native') {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    return {
      privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      publicPem: publicKey.export({ type: 'spki', format: 'pem' }) as string,
    };
  }
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 10);
  const certificate = generateSelfSignedCodeSigningCertificate({
    keyPair: convertKeyPairPEMToKeyPair({ privateKeyPEM: privatePem, publicKeyPEM: publicPem }),
    validityNotBefore: notBefore,
    validityNotAfter: notAfter,
    commonName,
  });
  return { privatePem, publicPem, certificatePem: convertCertificateToCertificatePEM(certificate) };
}

export interface Signer {
  keyId: string;
  algorithm: KeyAlgorithm;
  publicPem: string;
  /** Base64 signature of `bytes`. */
  sign(bytes: Buffer): string;
}

export const isManaged = (config: OtaConfig): boolean => config.signing.custody === 'managed';

/**
 * The release signer: OTA_SIGNING_KEY (PEM text) if set, else ota.json's private key file. `null`
 * for a managed key: the server signs, and no private key is read (OTA_SIGNING_KEY is ignored).
 */
export function loadSigner(env: NodeJS.ProcessEnv, config: OtaConfig, dir: string): Signer | null {
  if (isManaged(config)) return null;
  let pem = env.OTA_SIGNING_KEY;
  if (!pem) {
    if (!config.signing.privateKey) {
      throw new CliError(
        'ota.json signing has no privateKey. Run `ota keys init`, or set OTA_SIGNING_KEY in CI.',
      );
    }
    const file = path.resolve(dir, config.signing.privateKey);
    if (!existsSync(file)) {
      throw new CliError(
        `No signing key: ${config.signing.privateKey} doesn't exist. Run \`ota keys init\`, or set OTA_SIGNING_KEY in CI.`,
      );
    }
    pem = readFileSync(file, 'utf8');
  }
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new CliError(
      env.OTA_SIGNING_KEY
        ? 'OTA_SIGNING_KEY is not a PEM private key.'
        : `${config.signing.privateKey} is not a PEM private key.`,
    );
  }
  const algorithm = algorithmFor(config.framework);
  const want = algorithm === 'ed25519' ? 'ed25519' : 'rsa';
  if (key.asymmetricKeyType !== want) {
    throw new CliError(
      `The signing key is ${key.asymmetricKeyType}; ${config.framework} apps need ${want}.`,
    );
  }
  return {
    keyId: config.signing.keyId,
    algorithm,
    publicPem: createPublicKey(key).export({ type: 'spki', format: 'pem' }) as string,
    sign: (bytes) => sign(algorithm === 'ed25519' ? null : 'sha256', bytes, key).toString('base64'),
  };
}
