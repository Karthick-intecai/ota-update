'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { errorText } from '../../../lib/api';
import { authClient } from '../../../lib/auth-client';
import { safeNext } from '../../../lib/session';

/**
 * The second step of a sign-in for a user with two-factor on: reached from password sign-in on
 * `twoFactorRedirect`, and from the server's Google/GitHub callback. The pending sign-in is in
 * Better Auth's signed `two_factor` cookie, which `authClient` sends.
 */
export default function TwoFactorPage() {
  const router = useRouter();
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [trust, setTrust] = useState(false);

  function switchMethod() {
    setBackup(!backup);
    setCode('');
    setError(undefined);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    const body = trust ? { code: code.trim(), trustDevice: true } : { code: code.trim() };
    try {
      const { error } = backup
        ? await authClient.twoFactor.verifyBackupCode(body)
        : await authClient.twoFactor.verifyTotp(body);
      if (error) setError(errorText(error));
      else router.push(safeNext(new URLSearchParams(window.location.search).get('next')));
    } catch (e) {
      // No HTTP answer at all (server down, network, CORS): the client rejects.
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Two-factor authentication</h1>
      <form onSubmit={onSubmit}>
        <p>
          <label htmlFor="code">{backup ? 'Backup code' : 'Authenticator code'}</label>
          <br />
          {backup ? (
            <input
              id="code"
              autoComplete="off"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          ) : (
            <input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              aria-describedby="code-hint"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
          {!backup && (
            <>
              <br />
              <small id="code-hint">The 6-digit code from your authenticator app.</small>
            </>
          )}
        </p>
        <p>
          <label>
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />{' '}
            Trust this device for 30 days
          </label>
        </p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          Verify
        </button>
      </form>
      <p>
        <button type="button" onClick={switchMethod}>
          {backup ? 'Use an authenticator code' : 'Use a backup code'}
        </button>
      </p>
      <p>
        <Link href="/sign-in">Sign in again</Link>
      </p>
    </main>
  );
}
