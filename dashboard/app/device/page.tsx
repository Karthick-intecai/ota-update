'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { api, errorText, hasCode } from '../../lib/api';

type Decision = 'approve' | 'deny';

/**
 * Approve or deny a CLI login (`ota login`). The CLI opens `/device?user_code=XXXX-XXXX`; without
 * the parameter the code is typed in. Needs a signed-in browser session.
 */
export default function DevicePage() {
  return (
    <Suspense>
      <Device />
    </Suspense>
  );
}

function Device() {
  const fromLink = useSearchParams().get('user_code') ?? '';
  const [code, setCode] = useState(fromLink);
  const [decided, setDecided] = useState<Decision>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  async function decide(decision: Decision) {
    setError(undefined);
    setBusy(true);
    try {
      await api<void>('/v1/device/approve', {
        method: 'POST',
        body: JSON.stringify({ user_code: code.trim(), decision }),
      });
      setDecided(decision);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void decide('approve');
  }

  if (decided) {
    return (
      <main>
        <h1>Sign in to the CLI</h1>
        <p>
          {decided === 'approve'
            ? 'Approved. You can go back to your terminal.'
            : 'Denied. The terminal will not be signed in.'}
        </p>
      </main>
    );
  }

  return (
    <main>
      <h1>Sign in to the CLI</h1>
      <p>A command-line tool asks to sign in as you. Only go on if you started it.</p>
      <form onSubmit={onSubmit}>
        {fromLink ? (
          <p>
            Check that your terminal shows this code: <strong>{fromLink}</strong>
          </p>
        ) : (
          <p>
            <label htmlFor="user-code">Code shown in your terminal</label>
            <br />
            <input
              id="user-code"
              autoComplete="off"
              placeholder="XXXX-XXXX"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </p>
        )}
        {error !== undefined && <p role="alert">{errorText(error)}</p>}
        {hasCode(error, 'unauthenticated') && (
          <p>
            <Link href="/sign-in">Sign in</Link>, then open the link from your terminal again.
          </p>
        )}
        <button type="submit" disabled={busy}>
          Approve
        </button>{' '}
        <button type="button" disabled={busy} onClick={() => void decide('deny')}>
          Deny
        </button>
      </form>
    </main>
  );
}
