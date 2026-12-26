export type Protocol = 'expo-updates-v1' | 'native-v1';
export type SigningAlgorithm = 'ed25519' | 'rsa-v1_5-sha256';

export interface DraftFile {
  ord: number;
  role: 'launch' | 'asset';
  path: string;
  /** Lowercase hex. */
  sha256: string;
  size: number;
  contentType: string;
}

/** What the server fixed when the draft was opened; the signed bytes must agree with it. */
export interface DraftFacts {
  releaseId: string;
  sequence: number;
  createdAt: Date;
  runtimeVersion: string;
  platform: 'android' | 'ios';
  /** `<deliveryUrl>/v1/assets/<app public id>`; each file's URL is `<assetBaseUrl>/<sha256>`. */
  assetBaseUrl: string;
  files: DraftFile[];
}

export interface Mismatch {
  field: string;
  message: string;
}

/** Verifies and checks one device protocol's customer-signed bytes. Pure: no I/O. */
export interface ProtocolChecker {
  protocol: Protocol;
  algorithm: SigningAlgorithm;
  verify(publicKeyPem: string, bytes: Buffer, signatureB64: string): boolean;
  checkDescription(bytes: Buffer, draft: DraftFacts): Mismatch[];
  checkRollback(bytes: Buffer, draft: DraftFacts): Mismatch[];
}
