'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api, errorText, hasCode } from '../lib/api';
import { Card } from './ui';

/**
 * An organization's pages, unless it requires two-factor and the user hasn't set it up: then the
 * server's `two_factor_required` message and a link to set it up, instead of pages whose every
 * request would fail. Any other answer shows the pages (they handle their own errors).
 */
export function RequireOrgAccess({ org, children }: { org: string; children: ReactNode }) {
  const [blocked, setBlocked] = useState<unknown>();
  const [checked, setChecked] = useState(false);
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
  if (!checked) return <p className="text-zinc-600">Loading…</p>;
  if (blocked) {
    return (
      <Card className="flex flex-col gap-3">
        <h1 className="text-xl font-bold">Two-factor authentication required</h1>
        <p className="text-zinc-700">{errorText(blocked)}</p>
        <div>
          <Link href="/account/security" className="font-semibold">
            Set up two-factor
          </Link>
        </div>
      </Card>
    );
  }
  return <>{children}</>;
}
