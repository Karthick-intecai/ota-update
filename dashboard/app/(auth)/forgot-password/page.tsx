'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { errorText } from '../../../lib/api';
import { authClient, normalizeEmail } from '../../../lib/auth-client';

/** Asks for a password reset link, which lands on /reset-password. */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const { error } = await authClient.requestPasswordReset({
        email: normalizeEmail(email),
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) setError(errorText(error));
      else setSent(true);
    } catch (e) {
      // No HTTP answer at all (server down, network, CORS): the client rejects.
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Forgot your password?</h1>
      {sent ? (
        <p>
          If an account exists for that email, we sent it a link to reset the password. The link
          expires in 1 hour.
        </p>
      ) : (
        <form onSubmit={onSubmit}>
          <p>
            <label htmlFor="email">Email</label>
            <br />
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </p>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={busy}>
            Send reset link
          </button>
        </form>
      )}
      <p>
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </main>
  );
}
