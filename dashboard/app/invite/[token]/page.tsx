'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, errorText, hasCode } from '../../../lib/api';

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
 * verified email is the invited one.
 */
export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const path = `/v1/invitations/${encodeURIComponent(token)}`;
  const [preview, setPreview] = useState<Preview>();
  const [accepted, setAccepted] = useState<Accepted>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Preview>(path).then(setPreview, setError);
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

  return (
    <main>
      <h1>Invitation</h1>
      {preview && (
        <>
          <p>
            You are invited to join <strong>{preview.orgName}</strong> as{' '}
            <strong>{preview.role}</strong>.
          </p>
          <p>The invitation is for {preview.email}. Sign in with that email to accept it.</p>
        </>
      )}
      {!preview && error === undefined && <p>Loading…</p>}
      {error !== undefined && <p role="alert">{errorText(error)}</p>}
      {hasCode(error, 'unauthenticated') && (
        <p>
          <Link href="/sign-in">Sign in</Link>, then open the invitation link again.
        </p>
      )}
      {preview && (
        <button type="button" disabled={busy} onClick={() => void accept()}>
          Accept
        </button>
      )}
    </main>
  );
}
