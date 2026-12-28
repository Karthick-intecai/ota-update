'use client';

import { useParams } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { RequireOrgAccess } from '../../../components/require-org-access';
import { TopBar } from '../../../components/top-bar';
import { RequireSession } from '../../../lib/session';

/** Every `/o/:org` page: signed in only, with the top bar; remembers the org for `/`. */
export default function OrgLayout({ children }: { children: ReactNode }) {
  const { org } = useParams<{ org: string }>();
  useEffect(() => {
    if (org) localStorage.setItem('ota.lastOrg', org);
  }, [org]);
  return (
    <RequireSession>
      <TopBar />
      <main className="mx-auto flex max-w-[1100px] flex-col gap-8 px-6 pt-8 pb-16">
        <RequireOrgAccess org={org}>{children}</RequireOrgAccess>
      </main>
    </RequireSession>
  );
}
