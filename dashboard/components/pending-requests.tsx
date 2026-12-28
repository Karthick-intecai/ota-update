'use client';

import { useId, useState } from 'react';
import { api } from '../lib/api';
import { PLATFORM_LABEL, timeAgo } from '../lib/format';
import type { Me } from '../lib/session';
import type { DeploymentRequest } from '../lib/types';
import { useApi } from '../lib/use-api';
import { Modal } from './modal';
import { Button, ErrorText, inputClass, shortId } from './ui';

/**
 * The app page's "Waiting for approval" list (release rules): owners and admins approve or reject
 * someone else's request; the person who asked may cancel it. Shown only while something waits.
 */
export function PendingRequests({
  org,
  requestsUrl,
  requests,
  onChanged,
}: {
  org: string;
  requestsUrl: string;
  requests: DeploymentRequest[] | undefined;
  onChanged: () => void;
}) {
  const me = useApi<Me>('/v1/me');
  const [rejecting, setRejecting] = useState<DeploymentRequest>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  if (!requests?.length) return null;

  const myId = me.data?.user.id;
  const role = me.data?.orgs.find((o) => o.slug === org)?.role;
  const approver = role === 'owner' || role === 'admin';

  async function act(id: string, verb: 'approve' | 'reject' | 'cancel', body: object = {}) {
    setBusy(true);
    setError(undefined);
    try {
      await api(`${requestsUrl}/${id}/${verb}`, { method: 'POST', body: JSON.stringify(body) });
      setRejecting(undefined);
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="pending-h" className="flex flex-col gap-3">
      <h2 id="pending-h" className="text-[17px] font-semibold">
        Waiting for approval
      </h2>
      <ErrorText error={error} />
      <ul className="flex flex-col gap-2.5">
        {requests.map((r) => {
          const mine = r.requestedBy.kind === 'user' && r.requestedBy.id === myId;
          return (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4"
            >
              <div className="flex flex-col gap-0.5">
                <span className="font-medium">
                  {r.env} / {r.channel} · {PLATFORM_LABEL[r.platform]} {r.runtimeVersion}
                </span>
                <span className="text-sm text-zinc-700">
                  Release <span className="font-mono">{shortId(r.releaseId)}</span> at{' '}
                  {r.rolloutPercent}% · asked by {r.requestedBy.name} {timeAgo(r.createdAt)}
                </span>
              </div>
              <div className="flex gap-2">
                {approver && !mine && (
                  <>
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => void act(r.id, 'approve')}
                    >
                      Approve
                    </Button>
                    <Button disabled={busy} onClick={() => setRejecting(r)}>
                      Reject…
                    </Button>
                  </>
                )}
                {mine && (
                  <Button disabled={busy} onClick={() => void act(r.id, 'cancel')}>
                    Cancel request
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {rejecting && (
        <RejectDialog
          busy={busy}
          onClose={() => setRejecting(undefined)}
          onReject={(reason) => void act(rejecting.id, 'reject', reason ? { reason } : {})}
        />
      )}
    </section>
  );
}

function RejectDialog({
  busy,
  onClose,
  onReject,
}: {
  busy: boolean;
  onClose: () => void;
  onReject: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const id = useId();
  return (
    <Modal title="Reject this release?" onClose={onClose}>
      <p className="text-zinc-700">Nothing changes on devices. The person who asked is emailed.</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="font-medium">
          Reason (optional)
        </label>
        <textarea
          id={id}
          className={inputClass}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2.5">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="danger" disabled={busy} onClick={() => onReject(reason.trim())}>
          Reject
        </Button>
      </div>
    </Modal>
  );
}
