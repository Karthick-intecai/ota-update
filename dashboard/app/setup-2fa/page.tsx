'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Card, ErrorText } from '../../components/ui';
import { api } from '../../lib/api';
import { RequireSession, safeNext } from '../../lib/session';

/** Records that two-factor setup was offered, so it is offered only once per account. */
const markPrompted = () => api('/v1/me/two-factor-prompt', { method: 'POST' });

/**
 * Shown once to a new account: set up two-factor now, or skip (a banner keeps reminding).
 * `?next=` is where to go after skipping.
 */
export default function SetupTwoFactorPage() {
  return (
    <RequireSession>
      <Prompt />
    </RequireSession>
  );
}

function Prompt() {
  const router = useRouter();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  async function choose(setUp: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      await markPrompted();
      if (setUp) router.push('/account/security');
      else router.replace(safeNext(new URLSearchParams(window.location.search).get('next')));
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex max-w-[560px] flex-col gap-6 px-6 pt-16 pb-16">
      <Card className="flex flex-col gap-4">
        <h1 className="text-xl font-bold">Protect your account with two-factor authentication</h1>
        <p className="text-zinc-700">
          After your password (or Google / GitHub), you’ll enter a 6-digit code from an
          authenticator app on your phone. Someone who learns your password still can’t sign in or
          publish updates.
        </p>
        <ErrorText error={error} />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => choose(true)}>
            Set up now
          </Button>
          <Button disabled={busy} onClick={() => choose(false)}>
            Skip for now
          </Button>
        </div>
      </Card>
    </main>
  );
}
