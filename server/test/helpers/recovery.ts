/**
 * Test recovery sets, made the way `ota recovery init` makes them: per holder an Ed25519 key
 * (React Native) and an RSA key with a CA certificate (Expo) — holder 1 the self-signed root,
 * holder 2 an intermediate issued by it.
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import forge from 'node-forge';

export interface TestHolder {
  holder: 1 | 2;
  edPrivate: KeyObject;
  ed25519PublicKey: string;
  rsaPrivate: forge.pki.rsa.PrivateKey;
  rsaPublic: forge.pki.rsa.PublicKey;
  certificate: string;
  cert: forge.pki.Certificate;
}

export interface TestRecoverySet {
  holders: [TestHolder, TestHolder];
  /** The POST body that registers this set. */
  body: { holders: { holder: 1 | 2; ed25519PublicKey: string; certificate: string }[] };
}

const DAY = 86_400_000;

export function rawEd25519(key: KeyObject): string {
  const der = key.export({ type: 'spki', format: 'der' });
  return der.subarray(der.length - 32).toString('base64');
}

export function edKeyPair(): { edPrivate: KeyObject; ed25519PublicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { edPrivate: privateKey, ed25519PublicKey: rawEd25519(publicKey) };
}

export function rsaKeyPair(): {
  rsaPrivate: forge.pki.rsa.PrivateKey;
  rsaPublic: forge.pki.rsa.PublicKey;
} {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  const rsaPrivate = forge.pki.privateKeyFromPem(pem) as forge.pki.rsa.PrivateKey;
  return { rsaPrivate, rsaPublic: forge.pki.setRsaPublicKey(rsaPrivate.n, rsaPrivate.e) };
}

export interface CertOptions {
  cn: string;
  publicKey: forge.pki.PublicKey;
  /** Omit for self-signed. */
  issuer?: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey };
  signingKey?: forge.pki.rsa.PrivateKey;
  ca?: { pathLen?: number; keyCertSign?: boolean };
  /** Leaf flags (ignored for CA). */
  codeSigning?: boolean;
  notBefore?: Date;
  days: number;
}

export function makeCert(o: CertOptions): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = o.publicKey;
  cert.serialNumber = '01' + randomBytes(8).toString('hex');
  const from = o.notBefore ?? new Date(Date.now() - 60_000);
  cert.validity.notBefore = from;
  cert.validity.notAfter = new Date(from.getTime() + o.days * DAY);
  const subject = [{ name: 'commonName', value: o.cn }];
  cert.setSubject(subject);
  cert.setIssuer(o.issuer ? o.issuer.cert.subject.attributes : subject);
  const ext: object[] = o.ca
    ? [
        {
          name: 'basicConstraints',
          critical: true,
          cA: true,
          ...(o.ca.pathLen !== undefined ? { pathLenConstraint: o.ca.pathLen } : {}),
        },
        { name: 'keyUsage', critical: true, keyCertSign: o.ca.keyCertSign ?? true, cRLSign: true },
      ]
    : [
        { name: 'basicConstraints', critical: true, cA: false },
        { name: 'keyUsage', critical: true, digitalSignature: true },
        ...(o.codeSigning === false
          ? []
          : [{ name: 'extKeyUsage', critical: true, codeSigning: true }]),
      ];
  cert.setExtensions(ext);
  const key = o.signingKey ?? o.issuer?.key;
  if (!key) throw new Error('makeCert: no signing key');
  cert.sign(key, forge.md.sha256.create());
  return cert;
}

export const pem = (c: forge.pki.Certificate) => forge.pki.certificateToPem(c);

export function makeRecoverySet(org = 'acme'): TestRecoverySet {
  const one = { ...edKeyPair(), ...rsaKeyPair() };
  const rootCert = makeCert({
    cn: `${org} OTA recovery root`,
    publicKey: one.rsaPublic,
    signingKey: one.rsaPrivate,
    ca: { pathLen: 1 },
    days: 365 * 30,
  });
  const two = { ...edKeyPair(), ...rsaKeyPair() };
  const interCert = makeCert({
    cn: `${org} OTA recovery 2`,
    publicKey: two.rsaPublic,
    issuer: { cert: rootCert, key: one.rsaPrivate },
    ca: { pathLen: 0 },
    days: 365 * 30,
  });
  const holders: [TestHolder, TestHolder] = [
    { holder: 1, ...one, cert: rootCert, certificate: pem(rootCert) },
    { holder: 2, ...two, cert: interCert, certificate: pem(interCert) },
  ];
  return {
    holders,
    body: {
      holders: holders.map((h) => ({
        holder: h.holder,
        ed25519PublicKey: h.ed25519PublicKey,
        certificate: h.certificate,
      })),
    },
  };
}

/** The bytes a holder signs to prove they still have their file. */
export function checkMessage(org: string, holder: 1 | 2, nonce: string): Buffer {
  return Buffer.from(`ota-recovery-check\n${org}\n${holder}\n${nonce}`, 'utf8');
}

export function edSign(key: KeyObject, message: Buffer): string {
  return sign(null, message, key).toString('base64');
}

/** A React Native key certificate (`otaKeyCertificate`), signed by `holder`. */
export function rnKeyCertificate(
  holder: TestHolder,
  fields: { appId: string; keyId: string; serial: number; publicKey: string },
): { payload: string; signature: string } {
  const bytes = Buffer.from(
    JSON.stringify({
      type: 'otaKeyCertificate',
      appId: fields.appId,
      keyId: fields.keyId,
      serial: fields.serial,
      publicKey: fields.publicKey,
    }),
    'utf8',
  );
  return { payload: bytes.toString('base64'), signature: edSign(holder.edPrivate, bytes) };
}

/** An Expo code signing leaf for `publicKeyPem`, issued by `holder`; the chain to serve with it. */
export function expoChain(
  holder: TestHolder,
  set: TestRecoverySet,
  publicKeyPem: string,
  days = 365,
): string[] {
  const leaf = makeCert({
    cn: 'shop OTA signing (managed)',
    publicKey: forge.pki.publicKeyFromPem(publicKeyPem),
    issuer: { cert: holder.cert, key: holder.rsaPrivate },
    days,
  });
  return holder.holder === 1 ? [pem(leaf)] : [pem(leaf), set.holders[1].certificate];
}
