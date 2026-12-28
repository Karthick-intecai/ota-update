'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, errorText, hasCode } from '../lib/api';
import { useSession } from '../lib/session';
import { ConfirmDialog } from './confirm-dialog';
import { Button, Card, ErrorText } from './ui';

/**
 * An organization's pages, unless it requires two-factor and the user hasn't set it up: then the
 * server's `two_factor_required` message, a link to set it up, and a way to leave the
 * organization, instead of pages whose every request would fail. Any other answer shows the pages
 * (they handle their own errors).
 */
export function RequireOrgAccess({ org, children }: { org: string; children: ReactNode }) {
  const me = useSession();
  const router = useRouter();
  const [blocked, setBlocked] = useState<unknown>();
  const [checked, setChecked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<unknown>();
  useEffect(() => {
    let live = true;
    setChecked(false);
    setBlocked(undefined);
    api(`/v1/orgs/${org}`).then(
      () => live && setChecked(true),
      (e: unknown) => {
        if (!live) return;
        if (hasCode(e, 'two_factor_required')) setBlocked(e);
        setChecked(true);
      },
    );
    return () => {
      live = false;
    };
  }, [org]);

  async function leave() {
    setLeaving(false);
    setLeaveError(undefined);
    try {
      await api(`/v1/orgs/${org}/members/${me.user.id}`, { method: 'DELETE' });
      localStorage.removeItem('ota.lastOrg');
      router.push('/');
    } catch (e) {
      setLeaveError(e);
    }
  }

  if (!checked) return <p className="text-zinc-600">Loading…</p>;
  if (blocked) {
    const name = me.orgs.find((o) => o.slug === org)?.name ?? org;
    return (
      <Card className="flex flex-col gap-3">
        <h1 className="text-xl font-bold">Two-factor authentication required</h1>
        <p className="text-zinc-700">{errorText(blocked)}</p>
        <ErrorText error={leaveError} />
        <div className="flex flex-wrap items-center gap-4">
          <Link href="/account/security" className="font-semibold">
            Set up two-factor
          </Link>
          <Button variant="dangerLink" onClick={() => setLeaving(true)}>
            Leave organization
          </Button>
        </div>
        {leaving && (
          <ConfirmDialog
            title={`Leave ${name}?`}
            confirmLabel={`Leave ${name}`}
            onConfirm={leave}
            onClose={() => setLeaving(false)}
          >
            You lose access to its projects and apps. An admin can invite you again.
          </ConfirmDialog>
        )}
      </Card>
    );
  }
  return <>{children}</>;
}
