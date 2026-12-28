/**
 * Recovery key material (recovery keys): holder files, React Native key certificates and Expo
 * code signing chains. Private keys only ever exist encrypted on disk or in memory here.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import forge from 'node-forge';

const DAY_MS = 86_400_000;
export const ROOT_YEARS = 30;
export const LEAF_DAYS = 365;

export type Holder = 1 | 2;

/** What `ota recovery init` writes per holder (`ota-recovery-<org>-holder<n>.json`). */
export interface HolderFile {
  version: 1;
  org: string;
  holder: Holder;
  /** Encrypted PKCS#8 PEM (aes-256-cbc). */
  ed25519PrivateKey: string;
  /** Encrypted PKCS#8 PEM (aes-256-cbc). */
  rsaPrivateKey: string;
  /** This holder's CA certificate: the root (holder 1) or the intermediate (holder 2). */
  rsaCertificate: string;
  rootCertificate: string;
}

/** A holder file opened with its passphrase. */
export interface OpenHolder {
  file: HolderFile;
  ed25519: KeyObject;
  rsa: KeyObject;
}

/** What registers the set on the server. */
export interface HolderPublic {
  holder: Holder;
  ed25519PublicKey: string;
  certificate: string;
}

/** A public key object from a PEM, or from a public or private key object. */
const publicOf = (key: KeyObject | string): KeyObject =>
  typeof key !== 'string' && key.type === 'public' ? key : createPublicKey(key);

export function rawEd25519(key: KeyObject | string): string {
  const der = publicOf(key).export({ type: 'spki', format: 'der' });
  return der.subarray(der.length - 32).toString('base64');
}

function forgePrivate(key: KeyObject): forge.pki.rsa.PrivateKey {
  const pem = key.export({ type: 'pkcs8', format: 'pem' }) as string;
  return forge.pki.privateKeyFromPem(pem) as forge.pki.rsa.PrivateKey;
}

function forgePublic(pemOrKey: string | KeyObject): forge.pki.PublicKey {
  const pem = publicOf(pemOrKey).export({ type: 'spki', format: 'pem' }) as string;
  return forge.pki.publicKeyFromPem(pem);
}

function baseCert(cn: string, publicKey: forge.pki.PublicKey, days: number): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
  // A positive serial: a leading 01 byte keeps the top bit clear.
  cert.serialNumber = `01${randomBytes(15).toString('hex')}`;
  const from = new Date(Date.now() - 5 * 60_000);
  cert.validity.notBefore = from;
  cert.validity.notAfter = new Date(from.getTime() + days * DAY_MS);
  cert.setSubject([{ name: 'commonName', value: cn }]);
  return cert;
}

function caCert(
  cn: string,
  publicKey: forge.pki.PublicKey,
  pathLen: number,
  issuer:
    | { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }
    | { selfKey: forge.pki.rsa.PrivateKey },
): forge.pki.Certificate {
  const cert = baseCert(cn, publicKey, ROOT_YEARS * 365);
  cert.setIssuer('cert' in issuer ? issuer.cert.subject.attributes : cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', critical: true, cA: true, pathLenConstraint: pathLen },
    { name: 'keyUsage', critical: true, keyCertSign: true, cRLSign: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign('cert' in issuer ? issuer.key : issuer.selfKey, forge.md.sha256.create());
  return cert;
}

function encrypt(key: KeyObject, passphrase: string): string {
  return key.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }) as string;
}

/** Makes both holders' keys and certificates; returns their files and the public halves. */
export function makeRecoverySet(
  org: string,
  passphrases: [string, string],
): { files: [HolderFile, HolderFile]; publics: [HolderPublic, HolderPublic] } {
  const ed = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
  const rsa = [
    generateKeyPairSync('rsa', { modulusLength: 2048 }),
    generateKeyPairSync('rsa', { modulusLength: 2048 }),
  ];
  const rootKey = forgePrivate(rsa[0]!.privateKey);
  const root = caCert(`${org} OTA recovery root`, forgePublic(rsa[0]!.publicKey), 1, {
    selfKey: rootKey,
  });
  const inter = caCert(`${org} OTA recovery 2`, forgePublic(rsa[1]!.publicKey), 0, {
    cert: root,
    key: rootKey,
  });
  const rootPem = forge.pki.certificateToPem(root);
  const certs = [rootPem, forge.pki.certificateToPem(inter)];
  const files = [0, 1].map((i): HolderFile => ({
    version: 1,
    org,
    holder: (i + 1) as Holder,
    ed25519PrivateKey: encrypt(ed[i]!.privateKey, passphrases[i]!),
    rsaPrivateKey: encrypt(rsa[i]!.privateKey, passphrases[i]!),
    rsaCertificate: certs[i]!,
    rootCertificate: rootPem,
  })) as [HolderFile, HolderFile];
  const publics = [0, 1].map((i): HolderPublic => ({
    holder: (i + 1) as Holder,
    ed25519PublicKey: rawEd25519(ed[i]!.publicKey),
    certificate: certs[i]!,
  })) as [HolderPublic, HolderPublic];
  return { files, publics };
}

/** Decrypts a holder file's keys; throws `WrongPassphrase` when the passphrase doesn't open them. */
export class WrongPassphrase extends Error {}

export function openHolder(file: HolderFile, passphrase: string): OpenHolder {
  try {
    return {
      file,
      ed25519: createPrivateKey({ key: file.ed25519PrivateKey, format: 'pem', passphrase }),
      rsa: createPrivateKey({ key: file.rsaPrivateKey, format: 'pem', passphrase }),
    };
  } catch {
    throw new WrongPassphrase();
  }
}

/** The bytes a holder signs to prove they still have their file (matches the server). */
export function checkMessage(org: string, holder: Holder, nonce: string): Buffer {
  return Buffer.from(`ota-recovery-check\n${org}\n${holder}\n${nonce}`, 'utf8');
}

export function edSign(h: OpenHolder, bytes: Buffer): string {
  return sign(null, bytes, h.ed25519).toString('base64');
}

/** A React Native key certificate: the exact JSON the engine checks, signed by the holder. */
export function rnKeyCertificate(
  h: OpenHolder,
  fields: { appId: string; keyId: string; serial: number; publicKeyPem: string },
): { payload: string; signature: string } {
  const bytes = Buffer.from(
    JSON.stringify({
      type: 'otaKeyCertificate',
      appId: fields.appId,
      keyId: fields.keyId,
      serial: fields.serial,
      publicKey: rawEd25519(fields.publicKeyPem),
    }),
    'utf8',
  );
  return { payload: bytes.toString('base64'), signature: edSign(h, bytes) };
}

/**
 * An Expo code signing leaf for the managed key, issued by the holder's CA certificate, valid
 * `LEAF_DAYS`; returns the chain to serve (leaf, then holder 2's certificate when it signed).
 */
export function expoChain(h: OpenHolder, fields: { keyPublicPem: string; cn: string }): string[] {
  const issuer = forge.pki.certificateFromPem(h.file.rsaCertificate);
  const leaf = baseCert(fields.cn, forgePublic(fields.keyPublicPem), LEAF_DAYS);
  leaf.setIssuer(issuer.subject.attributes);
  leaf.setExtensions([
    { name: 'basicConstraints', critical: true, cA: false },
    { name: 'keyUsage', critical: true, digitalSignature: true },
    { name: 'extKeyUsage', critical: true, codeSigning: true },
  ]);
  leaf.sign(forgePrivate(h.rsa), forge.md.sha256.create());
  const leafPem = forge.pki.certificateToPem(leaf);
  return h.file.holder === 1 ? [leafPem] : [leafPem, h.file.rsaCertificate];
}
