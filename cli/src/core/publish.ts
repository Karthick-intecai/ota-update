import { createPublicKey, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ArtifactSet, FrameworkAdapter } from '../adapters/index.js';
import type { Api } from './api.js';
import { CliError } from './errors.js';
import type { Signer } from './signing.js';

interface DraftView {
  id: string;
  sequence: number;
  rollbackSequence: number;
  createdAt: string;
  rollbackCommitTime: string;
  assetBaseUrl: string;
  uploads: { sha256: string; url: string; headers: Record<string, string> }[];
}

interface KeyDetails {
  keyId: string;
  status: string;
  publicKey: string;
}

const spki = (pem: string) => {
  const key = pem.includes('CERTIFICATE')
    ? new X509Certificate(pem).publicKey
    : createPublicKey(pem);
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
};

/** Fails unless the signer's public key is the app's active server key with the signer's keyId. */
export async function checkSigner(api: Api, appPath: string, signer: Signer): Promise<void> {
  const keys = await api.get<KeyDetails[]>(`${appPath}/keys`);
  const key = keys.find((k) => k.keyId === signer.keyId && k.status === 'active');
  if (!key)
    throw new CliError(
      `The app has no active key "${signer.keyId}". Run \`ota keys init\` or check ota.json signing.keyId.`,
    );
  if (spki(key.publicKey) !== spki(signer.publicPem)) {
    throw new CliError(
      `The signing key doesn't match the active key "${signer.keyId}" on the server (wrong OTA_SIGNING_KEY or key file?).`,
    );
  }
}

/** Draft → upload missing files → describe → sign → commit. Returns the committed release. */
export async function publish(
  api: Api,
  appPath: string,
  adapter: FrameworkAdapter,
  set: ArtifactSet,
  signer: Signer,
  message?: string,
): Promise<{ id: string; files: number; uploaded: number }> {
  const draft = await api.post<DraftView>(`${appPath}/releases`, {
    platform: set.platform,
    runtimeVersion: set.runtimeVersion,
    ...(message !== undefined && { message }),
    files: set.files.map(({ localPath: _l, ...f }) => f),
  });
  for (const u of draft.uploads) {
    const f = set.files.find((x) => x.sha256 === u.sha256);
    if (!f)
      throw new CliError(`The server asked for a file this release doesn't have (${u.sha256}).`);
    const res = await fetch(u.url, {
      method: 'PUT',
      body: new Uint8Array(await readFile(f.localPath)),
      headers: u.headers,
    }).catch((err: Error) => {
      throw new CliError(`Uploading ${f.path} failed: ${err.message}`);
    });
    if (!res.ok) throw new CliError(`Uploading ${f.path} failed with ${res.status}.`);
  }
  const { description, rollback } = adapter.describe(
    {
      releaseId: draft.id,
      sequence: draft.sequence,
      rollbackSequence: draft.rollbackSequence,
      createdAt: draft.createdAt,
      rollbackCommitTime: draft.rollbackCommitTime,
      runtimeVersion: set.runtimeVersion,
      platform: set.platform,
      assetBaseUrl: draft.assetBaseUrl,
    },
    set,
  );
  await api.post(`${appPath}/releases/${draft.id}/commit`, {
    keyId: signer.keyId,
    description: description.toString('base64'),
    descriptionSignature: signer.sign(description),
    rollback: rollback.toString('base64'),
    rollbackSignature: signer.sign(rollback),
  });
  return { id: draft.id, files: set.files.length, uploaded: draft.uploads.length };
}
