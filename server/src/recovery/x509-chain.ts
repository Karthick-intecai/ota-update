/**
 * X.509 checks for Expo recovery chains. `validateChain` follows expo-updates'
 * `CertificateChain.kt` (SDK 58): what it accepts here, phones accept, and the reverse.
 */
import forge from 'node-forge';

export class ChainError extends Error {}

type Cert = forge.pki.Certificate;

interface BasicConstraints {
  cA?: boolean;
  pathLenConstraint?: number;
}
interface KeyUsage {
  digitalSignature?: boolean;
  keyCertSign?: boolean;
}
interface ExtKeyUsage {
  codeSigning?: boolean;
}

export function parseCertificate(pem: string): Cert {
  if (/PRIVATE KEY/.test(pem)) throw new ChainError('That is a private key, not a certificate.');
  try {
    return forge.pki.certificateFromPem(pem);
  } catch {
    throw new ChainError('Not a PEM certificate (RSA keys only).');
  }
}

const ext = <T>(c: Cert, name: string): T | undefined =>
  (c.getExtension(name) as T | null | undefined) ?? undefined;

/** Java's `basicConstraints`: -1 when not a CA, else the path length (unlimited: Infinity). */
function pathLen(c: Cert): number {
  const bc = ext<BasicConstraints>(c, 'basicConstraints');
  if (!bc?.cA) return -1;
  return bc.pathLenConstraint ?? Infinity;
}

const isCa = (c: Cert) => pathLen(c) > -1 && ext<KeyUsage>(c, 'keyUsage')?.keyCertSign === true;

const isCodeSigning = (c: Cert) =>
  ext<KeyUsage>(c, 'keyUsage')?.digitalSignature === true &&
  ext<ExtKeyUsage>(c, 'extKeyUsage')?.codeSigning === true;

function checkValidity(c: Cert, now: Date): void {
  if (now < c.validity.notBefore || now > c.validity.notAfter) {
    throw new ChainError('A certificate in the chain is expired or not yet valid.');
  }
}

/** Whether `issuer` signed `child` (subject/issuer names equal and the signature verifies). */
function issued(issuer: Cert, child: Cert): boolean {
  try {
    return issuer.verify(child);
  } catch {
    return false;
  }
}

/**
 * Validates `chain` (leaf first, then intermediates; the root not included) up to `rootPem`, as
 * expo-updates does with the served chain plus its embedded root. Returns the leaf.
 */
export function validateChain(chain: string[], rootPem: string, now = new Date()): Cert {
  if (chain.length === 0) throw new ChainError('No code signing certificate.');
  const certs = [...chain, rootPem].map(parseCertificate);
  certs.forEach((c) => checkValidity(c, now));
  for (let i = 0; i < certs.length - 1; i++) {
    if (!issued(certs[i + 1]!, certs[i]!)) throw new ChainError('Certificates do not chain.');
  }
  const root = certs[certs.length - 1]!;
  if (!issued(root, root)) throw new ChainError('Root certificate not self-signed.');
  if (!isCa(root))
    throw new ChainError('Root certificate subject must be a Certificate Authority.');
  let maxPath = pathLen(root);
  for (let i = certs.length - 2; i >= 1; i--) {
    const c = certs[i]!;
    if (!isCa(c))
      throw new ChainError('Non-leaf certificate subject must be a Certificate Authority.');
    if (maxPath <= 0)
      throw new ChainError('pathLen constraint violated by an intermediate certificate.');
    maxPath = Math.min(pathLen(c), maxPath - 1);
  }
  const leaf = certs[0]!;
  if (!isCodeSigning(leaf)) {
    throw new ChainError(
      'The first certificate is not a code signing certificate (Digital Signature + Code Signing).',
    );
  }
  return leaf;
}

/**
 * A recovery set's certificates: holder 1 a self-signed CA root with room for one intermediate,
 * holder 2 a CA intermediate issued by it with no room below (pathLen 0).
 */
export function validateRecoveryCertificates(
  rootPem: string,
  intermediatePem: string,
  now = new Date(),
): void {
  const root = parseCertificate(rootPem);
  const inter = parseCertificate(intermediatePem);
  checkValidity(root, now);
  checkValidity(inter, now);
  if (!issued(root, root)) throw new ChainError('Holder 1 must be a self-signed root certificate.');
  if (!isCa(root) || pathLen(root) < 1) {
    throw new ChainError('Holder 1 must be a CA certificate with pathLen 1 (keyCertSign).');
  }
  if (!issued(root, inter))
    throw new ChainError('Holder 2’s certificate must be issued by holder 1.');
  if (!isCa(inter) || pathLen(inter) !== 0) {
    throw new ChainError('Holder 2 must be a CA certificate with pathLen 0 (keyCertSign).');
  }
}

/** The certificate's public key as SPKI PEM (RSA). */
export function certificatePublicKeyPem(c: Cert): string {
  return forge.pki.publicKeyToPem(c.publicKey);
}
