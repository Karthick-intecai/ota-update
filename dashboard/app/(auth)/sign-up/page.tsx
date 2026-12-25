'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { errorText } from '../../../lib/api';
import { authClient, normalizeEmail, passwordProblem } from '../../../lib/auth-client';

/** Sign up with email and password; the emailed link lands on /verify-email. */
export default function SignUpPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string>();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = passwordProblem(password);
    if (problem) {
      setError(problem);
      return;
    }
    setError(undefined);
    setBusy(true);
    const normalized = normalizeEmail(email);
    try {
      const { error } = await authClient.signUp.email({
        name: name.trim(),
        email: normalized,
        password,
        callbackURL: `${window.location.origin}/verify-email?verified=1`,
      });
      if (error) setError(errorText(error));
      else setSentTo(normalized);
    } catch (e) {
      // No HTTP answer at all (server down, network, CORS): the client rejects.
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <main>
        <h1>Sign up</h1>
        <p>
          Check your inbox at {sentTo}: we sent a link to verify your email address. It expires in
          24 hours.
        </p>
        <p>
          <Link href="/verify-email">Send a new link</Link> · <Link href="/sign-in">Sign in</Link>
        </p>
      </main>
    );
  }

  return (
    <main>
      <h1>Sign up</h1>
      <form onSubmit={onSubmit}>
        <p>
          <label htmlFor="name">Name</label>
          <br />
          <input
            id="name"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </p>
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
          Sign up
        </button>
      </form>
      <p>
        Already have an account? <Link href="/sign-in">Sign in</Link>
      </p>
    </main>
  );
}
