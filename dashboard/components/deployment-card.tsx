'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { api, errorText } from '../lib/api';
import { PLATFORM_LABEL, timeAgo } from '../lib/format';
import type { AppDeployment, Release } from '../lib/types';
import { ConfirmDialog } from './confirm-dialog';
import { Button, shortId } from './ui';

function Badge({ d }: { d: AppDeployment }) {
  const [label, cls] = d.rolledBackAt
    ? ['Rolled back', 'bg-red-100 text-red-800']
    : d.paused
      ? ['Paused', 'bg-amber-100 text-amber-800']
      : ['Live', 'bg-green-100 text-green-800'];
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${cls}`}>{label}</span>;
}

/**
 * One deployment (environment / channel / platform / runtime): rollout slider applied on "Apply",
 * Pause/Resume, Rollback behind a confirm; the server's errors show on the card (spec §5).
 */
export function DeploymentCard({
  d,
  appUrl,
  base,
  release,
  onChanged,
}: {
  d: AppDeployment;
  appUrl: string;
  /** The app page's path, for release links. */
  base: string;
  /** The current release, when the page has it (for its message). */
  release?: Release;
  onChanged: () => void;
}) {
  const url = `${appUrl}/environments/${d.environment}/channels/${d.channel}/deployments/${d.platform}/${encodeURIComponent(d.runtimeVersion)}`;
  const target = `${d.environment} / ${d.channel}`;
  const [rollout, setRollout] = useState(d.rolloutPercent);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const sliderId = useId();
  useEffect(() => setRollout(d.rolloutPercent), [d.rolloutPercent]);

  async function send(init: RequestInit, path = url) {
    setBusy(true);
    setError(undefined);
    try {
      await api(path, init);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: object) => send({ method: 'PATCH', body: JSON.stringify(body) });
  const changed = rollout !== d.rolloutPercent;

  return (
    <article className="flex flex-col gap-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold">{target}</h3>
          <p className="mt-0.5 text-[13px] text-zinc-600">
            {PLATFORM_LABEL[d.platform]} · runtime {d.runtimeVersion}
          </p>
        </div>
        <Badge d={d} />
      </div>
      <p className="text-[13px] text-zinc-700">
        {d.rolledBackAt ? 'Rolled back ' : 'Current '}
        <Link href={`${base}/r/${d.currentReleaseId}`} className="font-mono">
          {shortId(d.currentReleaseId)}
        </Link>
        {release?.message && <> · “{release.message}”</>} · {timeAgo(d.rolledBackAt ?? d.updatedAt)}
      </p>
      {d.rolledBackAt ? (
        <p className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-[13px] text-zinc-700">
          Every phone on this channel goes back to the bundle built into the app. Deploy a new
          release to continue.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <label htmlFor={sliderId} className="flex justify-between text-[13px] text-zinc-700">
              <span>Rollout</span>
              <span className="font-semibold text-zinc-900">{rollout}%</span>
            </label>
            <input
              id={sliderId}
              type="range"
              min={1}
              max={100}
              value={rollout}
              onChange={(e) => setRollout(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
            <p className="text-xs text-zinc-600">
              {changed
                ? `Not applied yet: press Apply to change the rollout from ${d.rolloutPercent}% to ${rollout}%.`
                : d.paused
                  ? 'Paused: phones not on this release keep the previous one.'
                  : `About ${d.rolloutPercent}% of phones get this release.`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={busy || !changed}
              onClick={() => void patch({ rolloutPercent: rollout })}
            >
              Apply
            </Button>
            <Button disabled={busy} onClick={() => void patch({ paused: !d.paused })}>
              {d.paused ? 'Resume' : 'Pause'}
            </Button>
            <Button
              variant="danger"
              className="ml-auto"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              Rollback…
            </Button>
          </div>
        </>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-800"
        >
          {error}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title={`Roll back ${target}?`}
          confirmLabel="Roll back"
          requireText={d.environment === 'production' ? d.channel : undefined}
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void send({ method: 'POST' }, `${url}/rollback`);
          }}
        >
          Every {PLATFORM_LABEL[d.platform]} phone on this channel goes back to the bundle built
          into the app on its next check. Release{' '}
          <span className="font-mono">{shortId(d.currentReleaseId)}</span> stops being offered. To
          continue later, deploy a new release.
        </ConfirmDialog>
      )}
    </article>
  );
}
