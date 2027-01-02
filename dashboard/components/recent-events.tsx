'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { PLATFORM_LABEL, timeAgo } from '../lib/format';
import type { EventPage, EventView } from '../lib/types';
import { useApi } from '../lib/use-api';
import { Button, ErrorText, Loading, Table } from './ui';

const TYPE_LABEL: Record<string, string> = {
  crash: 'Crash',
  error: 'Error',
  anr: 'ANR',
  hang: 'Hang',
  message: 'Message',
};
const TYPE_COLOR: Record<string, string> = {
  crash: 'bg-red-50 text-red-800',
  anr: 'bg-amber-50 text-amber-800',
  hang: 'bg-amber-50 text-amber-800',
  error: 'bg-orange-50 text-orange-800',
  message: 'bg-zinc-100 text-zinc-700',
};

/** What happened, in one line: the exception when there is one, else the message. */
function summary(e: EventView): string {
  if (e.exceptionType)
    return e.exceptionValue ? `${e.exceptionType}: ${e.exceptionValue}` : e.exceptionType;
  return e.message;
}

/** The update a phone ran: `built-in` for the store build's own bundle, else the id's first part. */
function update(id: string): string {
  if (id === 'embedded') return 'built-in';
  if (!id) return '—';
  return id.split('-')[0]!;
}

/** The app's newest crash and error reports (Phase 3.1 goal 13); no grouping yet. */
export function RecentEvents({ appUrl }: { appUrl: string }) {
  const url = `${appUrl}/events`;
  const first = useApi<EventPage>(url);
  const [more, setMore] = useState<EventView[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<unknown>();
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setMore([]);
    setBefore(first.data?.nextBefore ?? null);
  }, [first.data]);

  async function loadMore() {
    if (!before) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await api<EventPage>(`${url}?before=${encodeURIComponent(before)}`);
      setMore((m) => [...m, ...page.items]);
      setBefore(page.nextBefore);
    } catch (e) {
      setMoreError(e);
    } finally {
      setLoadingMore(false);
    }
  }

  const events = [...(first.data?.items ?? []), ...more];
  return (
    <section aria-labelledby="events-h" className="flex flex-col gap-3">
      <h2 id="events-h" className="text-[17px] font-semibold">
        Recent events
      </h2>
      {first.loading && <Loading />}
      {first.error && <ErrorText error={first.error} />}
      {first.data && events.length === 0 && (
        <p className="rounded-xl border border-dashed border-zinc-300 bg-white p-5 text-zinc-600">
          No events yet. Crashes and errors from apps with <code>@ota/observability</code> show up
          here.
        </p>
      )}
      {events.length > 0 && (
        <Table minWidth={760}>
          <caption className="sr-only">Recent events</caption>
          <thead>
            <tr>
              <th>When</th>
              <th>Type</th>
              <th>What happened</th>
              <th>Platform</th>
              <th>Build</th>
              <th>Update</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.eventId}>
                <td className="whitespace-nowrap" title={e.timestamp}>
                  {timeAgo(e.timestamp)}
                </td>
                <td>
                  <span
                    className={`rounded px-2 py-0.5 text-[13px] font-medium ${TYPE_COLOR[e.type] ?? TYPE_COLOR.message}`}
                  >
                    {TYPE_LABEL[e.type] ?? e.type}
                  </span>
                </td>
                <td className="max-w-[360px] truncate" title={summary(e)}>
                  {summary(e)}
                </td>
                <td>{PLATFORM_LABEL[e.platform as 'android' | 'ios'] ?? e.platform}</td>
                <td className="whitespace-nowrap tabular-nums">
                  {e.nativeVersion} ({e.nativeBuild})
                </td>
                <td className="font-mono text-[13px]" title={e.updateId}>
                  {update(e.updateId)}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {moreError !== undefined && <ErrorText error={moreError} />}
      {before && (
        <div>
          <Button variant="secondary" onClick={loadMore} disabled={loadingMore}>
            Load more
          </Button>
        </div>
      )}
    </section>
  );
}
