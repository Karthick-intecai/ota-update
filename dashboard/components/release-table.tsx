'use client';

import Link from 'next/link';
import { count, PLATFORM_LABEL, timeAgo } from '../lib/format';
import type { Release } from '../lib/types';
import { Button, shortId, Table } from './ui';

/** An app's releases, newest first, with the funnel numbers (spec §5). */
export function ReleaseTable({
  releases,
  base,
  onDeploy,
}: {
  releases: Release[];
  /** The app page's path, e.g. `/o/acme/p/shop/a/rn-app`. */
  base: string;
  onDeploy?: (release: Release) => void;
}) {
  const num = 'text-right tabular-nums';
  return (
    <Table minWidth={860}>
      <thead>
        <tr>
          <th scope="col" style={{ width: '13%' }}>
            Release
          </th>
          <th scope="col" style={{ width: '22%' }}>
            Message
          </th>
          <th scope="col" style={{ width: '12%' }}>
            Platform
          </th>
          <th scope="col" style={{ width: '10%' }}>
            Created
          </th>
          <th scope="col" className="!text-right" style={{ width: '9%' }}>
            Offered
          </th>
          <th scope="col" className="!text-right" style={{ width: '9%' }}>
            Downloads
          </th>
          <th scope="col" className="!text-right" style={{ width: '9%' }}>
            Running
          </th>
          <th scope="col" className="!text-right" style={{ width: '8%' }}>
            Failed
          </th>
          <th scope="col" style={{ width: '8%' }}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {releases.map((r) => {
          const f = r.funnel ?? { offered: 0, downloads: 0, running: 0, failed: 0 };
          return (
            <tr key={r.id}>
              <th scope="row" className="font-medium">
                <Link href={`${base}/r/${r.id}`} className="font-mono">
                  {shortId(r.id)}
                </Link>
              </th>
              <td>{r.message ?? <span className="text-zinc-500">No message</span>}</td>
              <td>
                {PLATFORM_LABEL[r.platform]} · {r.runtimeVersion}
              </td>
              <td className="text-zinc-600">
                <time dateTime={r.createdAt} title={new Date(r.createdAt).toLocaleString()}>
                  {timeAgo(r.createdAt)}
                </time>
              </td>
              <td className={num}>{count(f.offered)}</td>
              <td className={num}>{count(f.downloads)}</td>
              <td className={num}>{count(f.running)}</td>
              <td
                className={`${num} ${f.failed > 0 ? 'font-semibold text-red-700' : 'text-zinc-600'}`}
              >
                {count(f.failed)}
              </td>
              <td>
                {onDeploy && r.status === 'committed' && (
                  <Button variant="link" onClick={() => onDeploy(r)}>
                    Deploy…
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
