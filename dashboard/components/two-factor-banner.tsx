'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

const HIDDEN_UNTIL = 'ota.2faBannerHiddenUntil';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The reminder while two-factor is off. Closing it hides it for 7 days in this browser; it comes
 * back until two-factor is set up.
 */
export function TwoFactorBanner() {
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    setHidden(Number(localStorage.getItem(HIDDEN_UNTIL) ?? 0) > Date.now());
  }, []);
  if (hidden) return null;

  function hide() {
    localStorage.setItem(HIDDEN_UNTIL, String(Date.now() + SEVEN_DAYS_MS));
    setHidden(true);
  }

  return (
    <div role="status" className="border-b border-amber-200 bg-amber-50 text-amber-900">
      <div className="mx-auto flex max-w-[1100px] items-center gap-3 px-6 py-2">
        <span aria-hidden="true">⚠️</span>
        <p className="flex-1">
          <span>Two-factor authentication is off.</span>{' '}
          <Link href="/account/security" className="font-semibold">
            Set it up
          </Link>
        </p>
        <button
          type="button"
          aria-label="Hide for 7 days"
          onClick={hide}
          className="cursor-pointer px-2 text-lg leading-none"
        >
          ×
        </button>
      </div>
    </div>
  );
}
