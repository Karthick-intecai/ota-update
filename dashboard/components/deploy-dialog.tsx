'use client';

import { useId, useState } from 'react';
import { api } from '../lib/api';
import { PLATFORM_LABEL } from '../lib/format';
import type { Release } from '../lib/types';
import { useApi } from '../lib/use-api';
import { Modal } from './modal';
import { Button, ErrorText, inputClass, shortId } from './ui';

interface EnvironmentView {
  name: string;
  channels: { name: string }[];
}

/**
 * Deploys a committed release to a chosen environment / channel at a rollout % (spec §5), or sends
 * it for approval where the environment needs it.
 */
export function DeployDialog({
  appUrl,
  release,
  onDone,
  onClose,
}: {
  appUrl: string;
  release: Release;
  onDone: () => void;
  onClose: () => void;
}) {
  const envs = useApi<EnvironmentView[]>(`${appUrl}/environments`);
  const targets = (envs.data ?? []).flatMap((e) => e.channels.map((c) => `${e.name}/${c.name}`));
  const [target, setTarget] = useState('');
  const [typed, setTyped] = useState('');
  const confirmId = useId();
  const [rollout, setRollout] = useState(100);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const targetId = useId();
  const rolloutId = useId();

  const [env, channel] = target.split('/');
  const production = env === 'production';
  const ready = targets.includes(target) && (!production || typed.trim() === channel);

  async function deploy() {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api<{ status?: string }>(
        `${appUrl}/environments/${env}/channels/${channel}/deployments/${release.platform}/${encodeURIComponent(release.runtimeVersion)}`,
        { method: 'PUT', body: JSON.stringify({ releaseId: release.id, rolloutPercent: rollout }) },
      );
      // Where approval is on, a developer's deploy waits for an owner or admin (release rules).
      if (res?.status === 'pending_approval') setQueued(true);
      else onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  if (queued) {
    return (
      <Modal title={`Deploy ${shortId(release.id)}`} onClose={onDone}>
        <p className="text-zinc-700">Sent for approval. An owner or admin will review it.</p>
        <div className="flex justify-end">
          <Button variant="primary" onClick={onDone}>
            Close
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Deploy ${shortId(release.id)}`} onClose={onClose}>
      <p className="text-zinc-700">
        {release.message ?? 'No message'} · {PLATFORM_LABEL[release.platform]} · runtime{' '}
        {release.runtimeVersion}
      </p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={targetId} className="font-medium">
          Environment and channel
        </label>
        <select
          id={targetId}
          className={inputClass}
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            setTyped('');
          }}
        >
          <option value="">Choose…</option>
          {targets.map((t) => (
            <option key={t} value={t}>
              {t.replace('/', ' / ')}
            </option>
          ))}
        </select>
      </div>
      {production && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={confirmId} className="font-medium">
            Type <span className="rounded bg-zinc-100 px-1.5 font-mono">{channel}</span> to deploy
            to production
          </label>
          <input
            id={confirmId}
            className={inputClass}
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={rolloutId} className="font-medium">
          Rollout %
        </label>
        <input
          id={rolloutId}
          type="number"
          min={1}
          max={100}
          className={`${inputClass} w-32`}
          value={rollout}
          onChange={(e) => setRollout(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
        />
      </div>
      <ErrorText error={error} />
      <div className="flex justify-end gap-2.5">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !ready} onClick={() => void deploy()}>
          Deploy
        </Button>
      </div>
    </Modal>
  );
}
