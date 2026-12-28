'use client';

import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { TwoFactorBanner } from '../components/two-factor-banner';
import { api, hasCode } from './api';

/** Where a new account is offered two-factor setup. */
const SETUP_PATH = '/setup-2fa';

export interface Me {
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified?: boolean;
    twoFactorEnabled?: boolean;
    /** True once the dashboard has offered two-factor setup (offered once per account). */
    twoFactorPrompted?: boolean;
    /** The account has a password: two-factor changes then need it. */
    hasPassword?: boolean;
  };
  orgs: { slug: string; name: string; role: 'owner' | 'admin' | 'developer' | 'viewer' }[];
}

const SessionContext = createContext<Me | null>(null);

/**
 * A `next` value to return to after sign-in: a path on this site only, else `/`. Resolved with the
 * URL parser (which drops tabs and newlines, so `/\t/evil.example` would leave the site) and
 * kept only when it stays on our origin.
 */
export function safeNext(next: string | null | undefined): string {
  const unsafe = [...(next ?? '')].some((ch) => ch.charCodeAt(0) < 0x20 || ch === '\\');
  if (!next || !next.startsWith('/') || unsafe) return '/';
  const origin = 'http://dashboard.invalid';
  try {
    const u = new URL(next, origin);
    return u.origin === origin ? u.pathname + u.search + u.hash : '/';
  } catch {
    return '/';
  }
}

/** Where a signed-out visitor goes: sign-in, then back to `path`. */
export const signInPath = (path: string) => `/sign-in?next=${encodeURIComponent(path)}`;

/**
 * Renders its children only for a signed-in user (`GET /v1/me`); a 401 goes to sign-in with
 * `next` (spec §8.8: the API's cookie isn't visible to Next's middleware). A new account is sent
 * to the two-factor offer once; while two-factor is off, a reminder banner is shown.
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    api<Me>('/v1/me').then(
      (found) => {
        // A new account is offered two-factor setup once, then comes back here.
        const offer = !found.user.twoFactorEnabled && found.user.twoFactorPrompted === false;
        if (offer && pathname !== SETUP_PATH) {
          router.replace(`${SETUP_PATH}?next=${encodeURIComponent(pathname)}`);
        } else {
          setMe(found);
        }
      },
      (e: unknown) => {
        if (hasCode(e, 'unauthenticated')) router.replace(signInPath(pathname));
        else setFailed('Could not reach the server. Reload to try again.');
      },
    );
  }, [router, pathname]);
  if (failed) return <p className="p-8 text-red-700">{failed}</p>;
  if (!me) return <p className="p-8 text-zinc-600">Loading…</p>;
  const banner =
    !me.user.twoFactorEnabled && pathname !== SETUP_PATH && pathname !== '/account/security';
  return (
    <SessionContext.Provider value={me}>
      {banner && <TwoFactorBanner />}
      {children}
    </SessionContext.Provider>
  );
}

/** The signed-in user and their organizations (inside `RequireSession`). */
export function useSession(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error('useSession outside RequireSession');
  return me;
}
