'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '../../../../../../../../components/confirm-dialog';
import { ReleaseRules } from '../../../../../../../../components/release-rules';
import {
  Button,
  Card,
  ErrorText,
  Loading,
  NotFound,
  PageTitle,
  Table,
} from '../../../../../../../../components/ui';
import { api, API_URL } from '../../../../../../../../lib/api';
import { timeAgo } from '../../../../../../../../lib/format';
import type { App } from '../../../../../../../../lib/types';
import { isNotFound, useApi } from '../../../../../../../../lib/use-api';

interface Key {
  id: string;
  algorithm: string;
  keyId: string;
  status: 'active' | 'retired';
  createdAt: string;
  retiredAt: string | null;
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
  const [retiring, setRetiring] = useState<Key>();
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
      <ReleaseRules />
      <section aria-labelledby="keys-h" className="flex flex-col gap-3">
        <h2 id="keys-h" className="text-[17px] font-semibold">
          Signing keys
        </h2>
        <p className="text-zinc-600">
          Keys are made with <Code>ota keys init</Code>; the private key never leaves your machine.
        </p>
        {keys.loading && !keys.data && <Loading />}
        <ErrorText error={keys.error ?? error} />
        {keys.data && (
          <Table minWidth={560}>
            <caption className="sr-only">Signing keys</caption>
            <thead>
              <tr>
                <th scope="col">Key ID</th>
                <th scope="col">Algorithm</th>
                <th scope="col">Status</th>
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
                  <td>{k.status === 'active' ? 'Active' : 'Retired'}</td>
                  <td className="text-zinc-600">{timeAgo(k.createdAt)}</td>
                  <td>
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
