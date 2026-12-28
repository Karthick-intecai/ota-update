'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { authClient } from '../lib/auth-client';
import { useSession } from '../lib/session';

/** Org switcher, project and app breadcrumbs, team and settings links, sign out (spec §5). */
export function TopBar() {
  const router = useRouter();
  const me = useSession();
  const { org, project, app } = useParams<{ org: string; project?: string; app?: string }>();
  const orgs = [...me.orgs].sort((a, b) => a.name.localeCompare(b.name));

  async function signOut() {
    await authClient.signOut().catch(() => undefined);
    router.push('/sign-in');
  }

  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex min-h-14 max-w-[1100px] flex-wrap items-center gap-4 px-6 py-2">
        <Link
          href="/"
          className="flex items-center gap-2 font-bold text-zinc-900 hover:no-underline"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#2563EB"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3v12" />
            <path d="m7 10 5 5 5-5" />
            <path d="M5 21h14" />
          </svg>
          OTA
        </Link>
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-zinc-600">
          <label className="sr-only" htmlFor="org-switch">
            Organization
          </label>
          <select
            id="org-switch"
            value={org}
            onChange={(e) => router.push(`/o/${e.target.value}`)}
            className="rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-zinc-900"
          >
            {orgs.map((o) => (
              <option key={o.slug} value={o.slug}>
                {o.name}
              </option>
            ))}
          </select>
          {project && (
            <>
              <span aria-hidden="true">/</span>
              <Link href={`/o/${org}/p/${project}`}>{project}</Link>
            </>
          )}
          {project && app && (
            <>
              <span aria-hidden="true">/</span>
              <Link href={`/o/${org}/p/${project}/a/${app}`}>{app}</Link>
            </>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-4">
          <Link href={`/o/${org}/settings/team`}>Team</Link>
          {project && <Link href={`/o/${org}/p/${project}/settings`}>CI tokens</Link>}
          <Link href="/account/security">Account</Link>
          <span className="text-zinc-600" title={me.user.email}>
            {me.user.name || me.user.email}
          </span>
          <button
            type="button"
            onClick={() => void signOut()}
            className="cursor-pointer font-medium text-blue-700 hover:underline"
          >
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
