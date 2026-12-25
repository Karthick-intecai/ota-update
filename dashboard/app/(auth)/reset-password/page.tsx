'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { errorText } from '../../../lib/api';
import { authClient, passwordProblem } from '../../../lib/auth-client';

/**
 * Where the emailed reset link lands: Better Auth adds `?token=`, or `?error=INVALID_TOKEN` for a
 * used or expired link. Resetting signs the user out everywhere.
 */
export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPassword />
    </Suspense>
  );
}

function ResetPassword() {
  const params = useSearchParams();
  const token = params.get('error') ? null : params.get('token');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = passwordProblem(password);
    if (problem) {
      setError(problem);
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      const { error } = await authClient.resetPassword({ newPassword: password, token: token! });
      if (error) setError(errorText(error));
      else setDone(true);
    } catch (e) {
      // No HTTP answer at all (server down, network, CORS): the client rejects.
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <main>
        <h1>Reset your password</h1>
        <p role="alert">This reset link is invalid or has expired.</p>
        <p>
          <Link href="/forgot-password">Ask for a new link</Link>
        </p>
      </main>
    );
  }

  if (done) {
    return (
      <main>
        <h1>Reset your password</h1>
        <p>
          Your password is reset, and you are signed out everywhere.{' '}
          <Link href="/sign-in">Sign in</Link>
        </p>
      </main>
    );
  }

  return (
    <main>
      <h1>Reset your password</h1>
      <form onSubmit={onSubmit}>
        <p>
          <label htmlFor="password">New password</label>
          <br />
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            aria-describedby="password-hint"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <br />
          <small id="password-hint">10 to 128 characters.</small>
        </p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          Reset password
        </button>
      </form>
    </main>
  );
}
