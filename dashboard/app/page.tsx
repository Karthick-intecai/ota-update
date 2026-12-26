'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { api, hasCode } from '../lib/api';
import { signInPath, type Me } from '../lib/session';

/** `/`: the last organization used, else the first by name, else `/welcome` (spec §8.10). */
export default function Home() {
  const router = useRouter();
  useEffect(() => {
    api<Me>('/v1/me').then(
      (me) => {
        const last = localStorage.getItem('ota.lastOrg');
        if (last && me.orgs.some((o) => o.slug === last)) return router.replace(`/o/${last}`);
        const [first] = [...me.orgs].sort((a, b) => a.name.localeCompare(b.name));
        router.replace(first ? `/o/${first.slug}` : '/welcome');
      },
      (e: unknown) => {
        if (hasCode(e, 'unauthenticated')) router.replace(signInPath('/'));
      },
    );
  }, [router]);
  return <p className="p-8 text-zinc-600">Loading…</p>;
}
