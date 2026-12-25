'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { errorText } from '../../../lib/api';
import { authClient, normalizeEmail } from '../../../lib/auth-client';

/**
 * Where the emailed verification link lands (`?verified=1`, or with `&error=` when Better Auth
 * refused the link), and where a new link is asked for.
 */
export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmail />
    </Suspense>
  );
}

function VerifyEmail() {
  const params = useSearchParams();
  const linkError = params.get('error');
  const verified = params.get('verified') === '1' && !linkError;

  return (
    <main>
      <h1>Verify your email</h1>
      {verified ? (
        <p>
          Your email is verified. <Link href="/sign-in">Sign in</Link>
        </p>
      ) : (
        <>
          {linkError ? (
            <p role="alert">
              {linkError === 'TOKEN_EXPIRED'
                ? 'This verification link has expired.'
                : 'This verification link is not valid.'}
            </p>
          ) : (
            <p>We sent a link to your email address. It expires in 24 hours.</p>
          )}
          <ResendForm />
        </>
      )}
    </main>
  );
}

function ResendForm() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const { error } = await authClient.sendVerificationEmail({
        email: normalizeEmail(email),
        callbackURL: `${window.location.origin}/verify-email?verified=1`,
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

  if (sent) return <p>We sent a new link if that account still needs one. Check your inbox.</p>;

  return (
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
        Send a new link
      </button>
    </form>
  );
}
