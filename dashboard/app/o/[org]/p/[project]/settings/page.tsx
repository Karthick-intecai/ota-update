'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../../../../../components/confirm-dialog';
import {
  Button,
  Card,
  ErrorText,
  inputClass,
  Loading,
  NotFound,
  PageTitle,
  Table,
} from '../../../../../../components/ui';
import { api, fieldError, hasCode } from '../../../../../../lib/api';
import { timeAgo } from '../../../../../../lib/format';
import { signInPath } from '../../../../../../lib/session';
import { isNotFound, useApi } from '../../../../../../lib/use-api';

const ENVS = ['development', 'staging', 'production'] as const;
const ACTIONS = ['read', 'publish'] as const;
type Scope = { env: (typeof ENVS)[number]; actions: (typeof ACTIONS)[number][] };

interface Token {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  expiresAt: string;
  lastUsedAt: string | null;
}

/** `/o/:org/p/:project/settings`: CI tokens, created (shown once), listed and revoked. */
export default function ProjectSettings() {
  const { org, project } = useParams<{ org: string; project: string }>();
  const pathname = usePathname();
  const url = `/v1/orgs/${org}/projects/${project}/ci-tokens`;
  const tokens = useApi<{ items: Token[] }>(url);
  const [name, setName] = useState('');
  const [days, setDays] = useState(90);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<unknown>();
  const [created, setCreated] = useState<string>();
  const [revoking, setRevoking] = useState<Token>();
  const [busy, setBusy] = useState(false);

  if (isNotFound(tokens.error)) return <NotFound />;

  const toggle = (key: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    const scopes: Scope[] = ENVS.map((env) => ({
      env,
      actions: ACTIONS.filter((a) => picked.has(`${env}:${a}`)),
    })).filter((s) => s.actions.length > 0);
    if (scopes.length === 0) {
      setError('Choose at least one environment action.');
      return;
    }
    setBusy(true);
    try {
      const t = await api<{ token: string }>(url, {
        method: 'POST',
        body: JSON.stringify({ name, expiresInDays: days, scopes }),
      });
      setCreated(t.token);
      setName('');
      setPicked(new Set());
      tokens.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(t: Token) {
    setRevoking(undefined);
    try {
      await api(`${url}/${t.id}`, { method: 'DELETE' });
      tokens.refetch();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <>
      <PageTitle sub="Tokens for CI to run ota release. Each acts only through its scopes.">
        CI tokens
      </PageTitle>
      {created && (
        <Card className="flex flex-col gap-3 !border-green-300 !bg-green-50">
          <h2 className="font-semibold">Copy your new token now</h2>
          <p className="text-[13px] text-zinc-700">
            It is shown only this once. Store it as the <code>OTA_TOKEN</code> secret in your CI.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded border border-zinc-300 bg-white px-3 py-2 font-mono break-all">
              {created}
            </code>
            <Button onClick={() => void navigator.clipboard?.writeText(created)}>Copy</Button>
            <Button variant="primary" onClick={() => setCreated(undefined)}>
              Done
            </Button>
          </div>
        </Card>
      )}
      <Card>
        <h2 className="mb-3 text-base font-semibold">Create a token</h2>
        <form onSubmit={(e) => void create(e)} className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="tok-name" className="font-medium">
                Token name
              </label>
              <input
                id="tok-name"
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              <ErrorText error={fieldError(error, 'name')} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="tok-days" className="font-medium">
                Expires in (days)
              </label>
              <input
                id="tok-days"
                type="number"
                min={1}
                max={365}
                className={`${inputClass} w-32`}
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
              <ErrorText error={fieldError(error, 'expiresInDays')} />
            </div>
          </div>
          <fieldset>
            <legend className="mb-2 font-medium">Scopes</legend>
            <div className="flex flex-wrap gap-6">
              {ENVS.map((env) => (
                <div key={env} className="flex flex-col gap-1">
                  <span className="text-[13px] font-semibold">{env}</span>
                  {ACTIONS.map((a) => (
                    <label key={a} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        aria-label={`${env} ${a}`}
                        checked={picked.has(`${env}:${a}`)}
                        onChange={() => toggle(`${env}:${a}`)}
                      />
                      {a}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </fieldset>
          <p className="text-[13px] text-zinc-600">
            Creating a token needs a sign-in from the last 15 minutes.
          </p>
          {hasCode(error, 'reauth_required') ? (
            <p role="alert" className="text-sm text-red-700">
              Your sign-in is older than 15 minutes.{' '}
              <Link href={signInPath(pathname)}>Sign in again</Link>, then create the token.
            </p>
          ) : (
            !fieldError(error, 'name') &&
            !fieldError(error, 'expiresInDays') && <ErrorText error={error} />
          )}
          <div>
            <Button type="submit" variant="primary" disabled={busy}>
              Create token
            </Button>
          </div>
        </form>
      </Card>
      <section className="flex flex-col gap-3">
        <h2 className="text-[17px] font-semibold">Tokens</h2>
        {tokens.loading && !tokens.data && <Loading />}
        {tokens.data?.items.length === 0 && <p className="text-zinc-600">No tokens yet.</p>}
        {!!tokens.data?.items.length && (
          <Table minWidth={720}>
            <caption className="sr-only">CI tokens</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Prefix</th>
                <th scope="col">Scopes</th>
                <th scope="col">Expires</th>
                <th scope="col">Last used</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tokens.data.items.map((t) => (
                <tr key={t.id}>
                  <td className="font-medium">{t.name}</td>
                  <td className="font-mono text-[13px]">{t.prefix}…</td>
                  <td>{t.scopes.map((s) => `${s.env}: ${s.actions.join(', ')}`).join(' · ')}</td>
                  <td>{new Date(t.expiresAt).toLocaleDateString('en-US')}</td>
                  <td className="text-zinc-600">
                    {t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'Never'}
                  </td>
                  <td>
                    <Button
                      variant="dangerLink"
                      aria-label={`Revoke ${t.name}…`}
                      onClick={() => setRevoking(t)}
                    >
                      Revoke…
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
      {revoking && (
        <ConfirmDialog
          title={`Revoke ${revoking.name}?`}
          confirmLabel="Revoke"
          onClose={() => setRevoking(undefined)}
          onConfirm={() => void revoke(revoking)}
        >
          CI jobs using this token stop working at once.
        </ConfirmDialog>
      )}
    </>
  );
}
