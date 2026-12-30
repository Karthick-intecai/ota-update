'use client';

import { useState } from 'react';
import { api } from '../lib/api';
import { ConfirmDialog } from './confirm-dialog';
import { Button, Card, ErrorText } from './ui';

/**
 * The app's crash-reporting key (Phase 3.1 goal 9). It is public, like the app id: apps ship it.
 * Regenerating it stops builds with the old key from reporting.
 */
export function IngestKey({
  appUrl,
  ingestKey,
  canEdit,
  onChanged,
}: {
  appUrl: string;
  ingestKey: string;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [key, setKey] = useState(ingestKey);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>();

  async function regenerate() {
    setAsking(false);
    setError(undefined);
    try {
      const r = await api<{ ingestKey: string }>(`${appUrl}/ingest-key/regenerate`, {
        method: 'POST',
      });
      setKey(r.ingestKey);
      onChanged();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-[17px] font-semibold">Crash reporting key</h2>
      <p className="text-zinc-600">
        <code>@ota/observability</code> sends crash and error reports with this key. It isn&apos;t
        secret: it can only send reports for this app. <code>ota init</code> writes it for you.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[13px] break-all">
          {key}
        </code>
        {canEdit && (
          <Button variant="secondary" onClick={() => setAsking(true)}>
            Regenerate
          </Button>
        )}
      </div>
      {error !== undefined && <ErrorText error={error} />}
      {asking && (
        <ConfirmDialog
          title="Regenerate the crash reporting key?"
          confirmLabel="Regenerate key"
          onConfirm={regenerate}
          onClose={() => setAsking(false)}
        >
          Builds with the old key stop reporting. Put the new key in the app and ship a new store
          build.
        </ConfirmDialog>
      )}
    </Card>
  );
}
