'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, errorText, hasCode } from '../../../lib/api';
import { authClient } from '../../../lib/auth-client';
import { type Me, signInPath } from '../../../lib/session';

/** `GET /v1/invitations/:token`. */
interface Preview {
  orgName: string;
  role: string;
  email: string;
}

/** `POST /v1/invitations/:token/accept`. */
interface Accepted {
  org: { slug: string; name: string };
  role: string;
}

/**
 * The emailed invitation link. Shows the organization and role; accepting needs a session whose
 * verified email is the invited one, so the page says which account is signed in and, when it is
 * the wrong one or none, how to switch instead of offering an Accept that can only fail.
 */
export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const path = `/v1/invitations/${encodeURIComponent(token)}`;
  const here = `/invite/${token}`;
  const [preview, setPreview] = useState<Preview>();
  /** The signed-in email; `null` when signed out; `undefined` while loading. */
  const [signedInAs, setSignedInAs] = useState<string | null>();
  const [accepted, setAccepted] = useState<Accepted>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Preview>(path).then(setPreview, setError);
    api<Me>('/v1/me').then(
      (me) => setSignedInAs(me.user.email),
      () => setSignedInAs(null),
    );
  }, [path]);

  async function accept() {
    setError(undefined);
    setBusy(true);
    try {
      setAccepted(await api<Accepted>(`${path}/accept`, { method: 'POST' }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function switchAccount() {
    setBusy(true);
    await authClient.signOut().catch(() => undefined);
    router.push(signInPath(here));
  }

  if (accepted) {
    return (
      <main>
        <h1>Invitation</h1>
        <p>
          You joined {accepted.org.name} as {accepted.role}. <Link href="/">Continue</Link>
        </p>
      </main>
    );
  }

  const sameEmail =
    preview && signedInAs && signedInAs.toLowerCase() === preview.email.toLowerCase();

  return (
    <main>
      <h1>Invitation</h1>
      {preview && (
        <p>
          You are invited to join <strong>{preview.orgName}</strong> as{' '}
          <strong>{preview.role}</strong>.
        </p>
      )}
      {(!preview || signedInAs === undefined) && error === undefined && <p>Loading…</p>}
      {error !== undefined && <p role="alert">{errorText(error)}</p>}
      {!preview && hasCode(error, 'not_found') && (
        <p>
          If you got more than one email, only the newest invitation email works. Otherwise ask an
          admin of the organization to send it again.
        </p>
      )}
      {preview && signedInAs === null && (
        <>
          <p>The invitation is for {preview.email}.</p>
          <p>
            <Link href={signInPath(here)}>Sign in as {preview.email}</Link>. New here?{' '}
            <Link href="/sign-up">Create an account</Link> with that email, verify it, then open
            this link again.
          </p>
        </>
      )}
      {preview && signedInAs && !sameEmail && (
        <>
          <p>
            You are signed in as {signedInAs}, but this invitation is for {preview.email}.
          </p>
          <button type="button" disabled={busy} onClick={() => void switchAccount()}>
            Sign out and switch account
          </button>
        </>
      )}
      {sameEmail && (
        <button type="button" disabled={busy} onClick={() => void accept()}>
          Accept
        </button>
      )}
    </main>
  );
}
