'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText } from '../../../lib/api';
import { authClient, normalizeEmail } from '../../../lib/auth-client';
import { safeNext } from '../../../lib/session';

/** `GET /v1/auth/providers`: the sign-in methods the server has on. */
interface Providers {
  google: boolean;
  github: boolean;
  emailPassword: boolean;
}

/** Where to go after signing in: `?next=` when it is a path on this site. */
const nextPath = () => safeNext(new URLSearchParams(window.location.search).get('next'));

/** Sign in with Google or GitHub (when the server has them on), or email and password. */
export default function SignInPage() {
  const router = useRouter();
  const [providers, setProviders] = useState<Providers>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Providers>('/v1/auth/providers').then(setProviders, (e: unknown) => setError(errorText(e)));
  }, []);

  async function social(provider: 'google' | 'github') {
    setError(undefined);
    try {
      const { error } = await authClient.signIn.social({
        provider,
        callbackURL: `${window.location.origin}${nextPath()}`,
      });
      if (error) setError(errorText(error));
    } catch (e) {
      // No HTTP answer at all (server down, network, CORS): the client rejects.
      setError(errorText(e));
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const { data, error } = await authClient.signIn.email({
        email: normalizeEmail(email),
        password,
      });
      if (error) {
        setError(errorText(error));
        return;
      }
      // With two-factor on, there is no session yet: the code is asked on /two-factor.
      const needsCode = !!data && 'twoFactorRedirect' in data && data.twoFactorRedirect === true;
      const next = nextPath();
      const codePage =
        next === '/' ? '/two-factor' : `/two-factor?next=${encodeURIComponent(next)}`;
      router.push(needsCode ? codePage : next);
    } catch (e) {
      // No HTTP answer at all (server down, network, CORS): the client rejects.
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Sign in</h1>
      {providers?.google && (
        <p>
          <button type="button" onClick={() => void social('google')}>
            Continue with Google
          </button>
        </p>
      )}
      {providers?.github && (
        <p>
          <button type="button" onClick={() => void social('github')}>
            Continue with GitHub
          </button>
        </p>
      )}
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
        <p>
          <label htmlFor="password">Password</label>
          <br />
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          Sign in
        </button>
      </form>
      <p>
        <Link href="/forgot-password">Forgot your password?</Link>
      </p>
      <p>
        No account yet? <Link href="/sign-up">Sign up</Link>
      </p>
      <p>
        No verification email? <Link href="/verify-email">Send a new link</Link>
      </p>
    </main>
  );
}
