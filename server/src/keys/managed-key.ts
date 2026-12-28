import { randomBytes } from 'node:crypto';
import forge from 'node-forge';
import type { KeySafe, SafeKeyType } from './key-safe';
import { transitKeyName } from './key-safe';
import type { KeyAlgorithm } from './parse-public-key';

/** The key ID of the managed key every new app gets. */
export const DEFAULT_MANAGED_KEY_ID = 'ota-main';

export interface ManagedKey {
  algorithm: KeyAlgorithm;
  publicKeyPem: string;
  /** Expo only: the self-signed code-signing certificate. */
  certificatePem: string | null;
}

/** React Native apps verify Ed25519; Expo apps RSA PKCS#1 v1.5 SHA-256 (as for customer keys). */
export const safeKeyType = (framework: string): SafeKeyType =>
  framework === 'expo' ? 'rsa-2048' : 'ed25519';
export const algorithmOf = (type: SafeKeyType): KeyAlgorithm =>
  type === 'rsa-2048' ? 'rsa-v1_5-sha256' : 'ed25519';

/**
 * Makes key `keyId` of an app in the key safe and returns its public half (and, for Expo, its
 * certificate). Runs outside any database transaction; a key left unused by a failed insert is
 * harmless.
 */
export async function prepareManagedKey(
  safe: KeySafe,
  app: { id: string; slug: string; framework: string },
  keyId: string,
): Promise<ManagedKey> {
  const type = safeKeyType(app.framework);
  const name = transitKeyName(app.id, keyId);
  await safe.createKey(name, type);
  const publicKeyPem = await safe.publicKeyPem(name);
  const certificatePem =
    type === 'rsa-2048'
      ? await makeCodeSigningCertificate(
          publicKeyPem,
          (tbs) => safe.sign(name, tbs, type),
          `${app.slug} OTA signing (${keyId})`,
        )
      : null;
  return { algorithm: algorithmOf(type), publicKeyPem, certificatePem };
}

/**
 * The same self-signed code-signing certificate `ota keys init` makes for Expo (fields of
 * @expo/code-signing-certificates, 10 years), signed by the key safe instead of a local key:
 * the to-be-signed bytes go to `signTbs`, which returns a base64 RSA PKCS#1 v1.5 SHA-256 signature.
 */
export async function makeCodeSigningCertificate(
  publicKeyPem: string,
  signTbs: (tbs: Buffer) => Promise<string>,
  commonName: string,
): Promise<string> {
  const { pki, asn1 } = forge;
  const cert = pki.createCertificate();
  cert.publicKey = pki.publicKeyFromPem(publicKeyPem);
  // Positive serial: clear the top bit.
  const serial = randomBytes(9);
  serial[0]! &= 0x7f;
  cert.serialNumber = serial.toString('hex');
  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 10);
  cert.validity.notBefore = notBefore;
  cert.validity.notAfter = notAfter;
  const attrs = [{ name: 'commonName', value: commonName }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    {
      name: 'keyUsage',
      critical: true,
      keyCertSign: false,
      digitalSignature: true,
      nonRepudiation: false,
      keyEncipherment: false,
      dataEncipherment: false,
    },
    {
      name: 'extKeyUsage',
      critical: true,
      serverAuth: false,
      clientAuth: false,
      codeSigning: true,
      emailProtection: false,
      timeStamping: false,
    },
  ]);
  // What cert.sign() does, with the signature made by the key safe.
  const oid = pki.oids.sha256WithRSAEncryption!;
  cert.signatureOid = oid;
  cert.siginfo.algorithmOid = oid;
  // getTBSCertificate is public in node-forge but missing from its types.
  const getTbs = (
    pki as unknown as { getTBSCertificate(c: forge.pki.Certificate): forge.asn1.Asn1 }
  ).getTBSCertificate;
  const tbs = asn1.toDer(getTbs(cert)).getBytes();
  const signature = await signTbs(Buffer.from(tbs, 'binary'));
  cert.signature = Buffer.from(signature, 'base64').toString('binary');
  return pki.certificateToPem(cert);
}
