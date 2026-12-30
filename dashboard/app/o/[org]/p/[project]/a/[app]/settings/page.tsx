'use client';

import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../../../../../../../components/confirm-dialog';
import { IngestKey } from '../../../../../../../../components/ingest-key';
import { recoveryLabel } from '../../../../../../../../components/recovery-keys';
import { ReleaseRules } from '../../../../../../../../components/release-rules';
import {
  Button,
  Card,
  ErrorText,
  Loading,
  NotFound,
  PageTitle,
  Table,
  inputClass,
} from '../../../../../../../../components/ui';
import { api, API_URL } from '../../../../../../../../lib/api';
import { timeAgo } from '../../../../../../../../lib/format';
import { type Me } from '../../../../../../../../lib/session';
import type { App } from '../../../../../../../../lib/types';
import { isNotFound, useApi } from '../../../../../../../../lib/use-api';

interface Key {
  id: string;
  algorithm: string;
  keyId: string;
  status: 'active' | 'retired';
  /** `managed`: OTA's key safe holds it and signs; `customer`: the customer holds the private key. */
  custody: 'managed' | 'customer';
  publicKey: string;
  /** Expo managed keys: the code-signing certificate to build the app with. */
  certificate: string | null;
  /** Recovery keys: the serial a holder certified the key with (null: not certified). */
  serial?: number | null;
  /** Expo: when the key's signing certificate expires. */
  certificateNotAfter?: string | null;
  createdAt: string;
  retiredAt: string | null;
}

/**
 * The raw Ed25519 public key (base64 of its 32 bytes) that dev.ota.publicKey / OTAPublicKey take,
 * from its SPKI PEM: the key is the last 32 bytes of the DER.
 */
function rawEd25519(pem: string): string {
  const der = atob(pem.replace(/-----[^-]+-----|\s/g, ''));
  return btoa(der.slice(-32));
}

function Code({ children }: { children: string }) {
  return (
    <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[13px] break-all">
      {children}
    </code>
  );
}

/**
 * `/o/:org/p/:project/a/:app/settings`: app id, setup values, release rules, signing keys (spec §5).
 */
export default function AppSettings() {
  const { org, project, app } = useParams<{ org: string; project: string; app: string }>();
  const appUrl = `/v1/orgs/${org}/projects/${project}/apps/${app}`;
  const info = useApi<App>(appUrl);
  const keys = useApi<Key[]>(`${appUrl}/keys`);
  const me = useApi<Me>('/v1/me');
  const role = me.data?.orgs.find((o) => o.slug === org)?.role;
  const canEdit = role === 'owner' || role === 'admin';
  const [retiring, setRetiring] = useState<Key>();
  const [creating, setCreating] = useState(false);
  const [newKeyId, setNewKeyId] = useState('');
  const [error, setError] = useState<unknown>();

  if (isNotFound(info.error)) return <NotFound />;
  const a = info.data;

  async function retire(k: Key) {
    setRetiring(undefined);
    setError(undefined);
    try {
      await api(`${appUrl}/keys/${k.id}/retire`, { method: 'POST' });
      keys.refetch();
    } catch (e) {
      setError(e);
    }
  }

  async function createManaged(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    try {
      await api(`${appUrl}/keys`, {
        method: 'POST',
        body: JSON.stringify({ keyId: newKeyId.trim(), custody: 'managed' }),
      });
      setCreating(false);
      setNewKeyId('');
      keys.refetch();
    } catch (err) {
      setError(err);
    }
  }

  function downloadCertificate(k: Key) {
    const url = URL.createObjectURL(new Blob([k.certificate!], { type: 'application/x-pem-file' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `ota-${k.keyId}-certificate.pem`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <PageTitle>App settings</PageTitle>
      {!a && <Loading />}
      {a && (
        <Card className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Setup</h2>
          <p>
            App ID: <Code>{a.id}</Code>
          </p>
          {a.framework === 'expo' ? (
            <p>
              Update URL: <Code>{`${API_URL}/v1/expo/${a.id}/manifest`}</Code>
            </p>
          ) : (
            <p>
              Server URL: <Code>{API_URL}</Code>
            </p>
          )}
          <p className="text-zinc-600">
            Run <Code>ota init</Code> in the app’s folder: it prints the exact values to paste for{' '}
            {a.framework === 'expo' ? 'app.json' : 'AndroidManifest.xml and Info.plist'}.
          </p>
        </Card>
      )}
      {a && (
        <IngestKey
          appUrl={appUrl}
          ingestKey={a.ingestKey}
          canEdit={canEdit}
          onChanged={info.refetch}
        />
      )}
      <ReleaseRules />
      <section aria-labelledby="keys-h" className="flex flex-col gap-3">
        <h2 id="keys-h" className="text-[17px] font-semibold">
          Signing keys
        </h2>
        <p className="text-zinc-600">
          Keys managed by OTA stay in OTA’s key safe, which signs each release; nobody can download
          their private key. Your own keys are made with <Code>ota keys rotate --own-key</Code>;
          their private key never leaves your machine.
        </p>
        {canEdit && !creating && (
          <div>
            <Button onClick={() => setCreating(true)}>Create managed key…</Button>
          </div>
        )}
        {creating && (
          <Card>
            <form
              onSubmit={(e) => void createManaged(e)}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex flex-col gap-1.5">
                <label htmlFor="new-key-id" className="font-medium">
                  Key ID
                </label>
                <input
                  id="new-key-id"
                  className={inputClass}
                  value={newKeyId}
                  required
                  maxLength={64}
                  pattern="[A-Za-z0-9][A-Za-z0-9._\-]*"
                  onChange={(e) => setNewKeyId(e.target.value)}
                />
              </div>
              <Button variant="primary" type="submit">
                Create key
              </Button>
              <Button onClick={() => setCreating(false)}>Cancel</Button>
            </form>
            <p className="mt-2 text-[13px] text-zinc-600">
              Apps only accept releases signed with a key they were built with: ship a store build
              with the new {a?.framework === 'expo' ? 'certificate' : 'public key'} before releasing
              with it.
            </p>
          </Card>
        )}
        {keys.loading && !keys.data && <Loading />}
        <ErrorText error={keys.error ?? error} />
        {keys.data && (
          <Table minWidth={560}>
            <caption className="sr-only">Signing keys</caption>
            <thead>
              <tr>
                <th scope="col">Key ID</th>
                <th scope="col">Algorithm</th>
                <th scope="col">Held by</th>
                <th scope="col">Status</th>
                <th scope="col">Recovery</th>
                <th scope="col">Added</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {keys.data.map((k) => (
                <tr key={k.id}>
                  <td className="font-mono">{k.keyId}</td>
                  <td>{k.algorithm}</td>
                  <td>{k.custody === 'managed' ? 'Managed by OTA' : 'Your own key'}</td>
                  <td>{k.status === 'active' ? 'Active' : 'Retired'}</td>
                  <td>
                    <RecoveryCell k={k} />
                  </td>
                  <td className="text-zinc-600">{timeAgo(k.createdAt)}</td>
                  <td className="flex flex-wrap gap-3">
                    {k.custody === 'managed' && k.status === 'active' && k.certificate && (
                      <Button
                        variant="link"
                        aria-label={`Download certificate for ${k.keyId}`}
                        onClick={() => downloadCertificate(k)}
                      >
                        Download certificate
                      </Button>
                    )}
                    {k.custody === 'managed' && k.status === 'active' && !k.certificate && (
                      <Button
                        variant="link"
                        aria-label={`Copy public key of ${k.keyId}`}
                        onClick={() => void navigator.clipboard?.writeText(rawEd25519(k.publicKey))}
                      >
                        Copy public key
                      </Button>
                    )}
                    {k.status === 'active' && (
                      <Button
                        variant="dangerLink"
                        aria-label={`Retire ${k.keyId}…`}
                        onClick={() => setRetiring(k)}
                      >
                        Retire…
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
      {retiring && (
        <ConfirmDialog
          title={`Retire key ${retiring.keyId}?`}
          confirmLabel="Retire"
          onClose={() => setRetiring(undefined)}
          onConfirm={() => void retire(retiring)}
        >
          New releases can no longer be signed with it. Phones keep verifying with the key built
          into the app, so retire a key only after a store build with the new key is out.
        </ConfirmDialog>
      )}
    </>
  );
}

function RecoveryCell({ k }: { k: Key }) {
  const label = recoveryLabel(k);
  return label ? (
    <span className={label.className}>{label.text}</span>
  ) : (
    <span className="text-zinc-400">—</span>
  );
}
