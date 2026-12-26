'use client';

import { useParams } from 'next/navigation';
import { FunnelView } from '../../../../../../../../../components/funnel';
import {
  ErrorText,
  Loading,
  NotFound,
  PageTitle,
  Table,
} from '../../../../../../../../../components/ui';
import { bytes, PLATFORM_LABEL, timeAgo } from '../../../../../../../../../lib/format';
import type { AppDeployment, Release } from '../../../../../../../../../lib/types';
import { isNotFound, useApi } from '../../../../../../../../../lib/use-api';

const EMPTY = { offered: 0, downloads: 0, running: 0, failed: 0 };

/** `/o/:org/p/:project/a/:app/r/:id`: a release's facts, funnel, deployments and files. */
export default function ReleasePage() {
  const { org, project, app, id } = useParams<{
    org: string;
    project: string;
    app: string;
    id: string;
  }>();
  const appUrl = `/v1/orgs/${org}/projects/${project}/apps/${app}`;
  const release = useApi<Release>(`${appUrl}/releases/${id}`);
  const deployments = useApi<AppDeployment[]>(`${appUrl}/deployments`);

  if (isNotFound(release.error)) return <NotFound />;
  if (release.error) return <ErrorText error={release.error} />;
  const r = release.data;
  if (!r) return <Loading />;

  const facts: [string, string][] = [
    ['Platform', PLATFORM_LABEL[r.platform]],
    ['Runtime', r.runtimeVersion],
    ['Sequence', String(r.sequence)],
    ['Signing key', r.keyId ?? '–'],
    ['Created', timeAgo(r.createdAt)],
  ];
  const mine = (deployments.data ?? []).filter((d) => d.currentReleaseId === r.id);

  return (
    <>
      <PageTitle sub={<span className="font-mono text-[13px]">{r.id}</span>}>
        {r.message ?? 'No message'}
      </PageTitle>
      <ul
        aria-label="Release facts"
        className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4 rounded-xl border border-zinc-200 bg-white p-5"
      >
        {facts.map(([k, v]) => (
          <li key={k} className="flex flex-col gap-1">
            <span className="text-xs font-semibold tracking-wide text-zinc-600 uppercase">{k}</span>
            <span className="font-medium">{v}</span>
          </li>
        ))}
      </ul>
      <FunnelView funnel={r.funnel ?? EMPTY} />
      <section aria-labelledby="rd-deps" className="flex flex-col gap-3">
        <h2 id="rd-deps" className="text-[17px] font-semibold">
          Deployments
        </h2>
        <ErrorText error={deployments.error} />
        {deployments.data && mine.length === 0 && (
          <p className="text-zinc-600">This release isn’t deployed anywhere.</p>
        )}
        {mine.length > 0 && (
          <Table minWidth={560}>
            <caption className="sr-only">Deployments</caption>
            <thead>
              <tr>
                <th scope="col">Environment / channel</th>
                <th scope="col">Rollout</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {mine.map((d) => (
                <tr key={`${d.environment}/${d.channel}/${d.platform}`}>
                  <td>{`${d.environment} / ${d.channel}`}</td>
                  <td>{d.rolloutPercent}%</td>
                  <td>{d.rolledBackAt ? 'Rolled back' : d.paused ? 'Paused' : 'Live'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
      <section aria-labelledby="rd-files" className="flex flex-col gap-3">
        <h2 id="rd-files" className="text-[17px] font-semibold">
          Files
        </h2>
        <Table minWidth={560}>
          <caption className="sr-only">Files</caption>
          <thead>
            <tr>
              <th scope="col">Path</th>
              <th scope="col">Role</th>
              <th scope="col" className="!text-right">
                Size
              </th>
              <th scope="col">SHA-256</th>
            </tr>
          </thead>
          <tbody>
            {r.files.map((f) => (
              <tr key={f.path}>
                <td className="font-mono text-[13px]">{f.path}</td>
                <td>{f.role}</td>
                <td className="text-right tabular-nums">{bytes(f.size)}</td>
                <td className="font-mono text-[13px]" title={f.sha256}>
                  {f.sha256.slice(0, 8)}…
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </section>
    </>
  );
}
