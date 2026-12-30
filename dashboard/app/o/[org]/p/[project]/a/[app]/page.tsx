'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DeployDialog } from '../../../../../../../components/deploy-dialog';
import { DeploymentCard } from '../../../../../../../components/deployment-card';
import { PendingRequests } from '../../../../../../../components/pending-requests';
import { RecentEvents } from '../../../../../../../components/recent-events';
import { ReleaseTable } from '../../../../../../../components/release-table';
import {
  Button,
  ErrorText,
  Loading,
  NotFound,
  PageTitle,
} from '../../../../../../../components/ui';
import { api } from '../../../../../../../lib/api';
import { FRAMEWORK_LABEL, PLATFORM_LABEL } from '../../../../../../../lib/format';
import type {
  App,
  AppDeployment,
  DeploymentRequest,
  Release,
} from '../../../../../../../lib/types';
import { isNotFound, useApi } from '../../../../../../../lib/use-api';

interface Page {
  items: Release[];
  nextCursor: string | null;
}

/** `/o/:org/p/:project/a/:app`: releases waiting for approval, deployments, releases (spec §5). */
export default function AppPage() {
  const { org, project, app } = useParams<{ org: string; project: string; app: string }>();
  const appUrl = `/v1/orgs/${org}/projects/${project}/apps/${app}`;
  const base = `/o/${org}/p/${project}/a/${app}`;
  const info = useApi<App>(appUrl);
  const first = useApi<Page>(`${appUrl}/releases`);
  const deployments = useApi<AppDeployment[]>(`${appUrl}/deployments`);
  const requestsUrl = `${appUrl}/deployment-requests`;
  const requests = useApi<DeploymentRequest[]>(requestsUrl);
  const [deploying, setDeploying] = useState<Release>();
  const [more, setMore] = useState<Release[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<unknown>();
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setMore([]);
    setCursor(first.data?.nextCursor ?? null);
  }, [first.data]);

  if (isNotFound(info.error)) return <NotFound />;

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await api<Page>(`${appUrl}/releases?cursor=${encodeURIComponent(cursor)}`);
      setMore((m) => [...m, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      setMoreError(e);
    } finally {
      setLoadingMore(false);
    }
  }

  const releases = [...(first.data?.items ?? []), ...more];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <PageTitle
          sub={
            info.data && (
              <>
                {FRAMEWORK_LABEL[info.data.framework]} ·{' '}
                {info.data.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')} ·{' '}
                <span className="font-mono text-[13px]">{info.data.id}</span>
              </>
            )
          }
        >
          {info.data?.name ?? app}
        </PageTitle>
        <Link
          href={`${base}/settings`}
          className="rounded-lg border border-zinc-300 bg-white px-4 py-2 font-medium text-zinc-900 hover:no-underline"
        >
          App settings
        </Link>
      </div>

      <PendingRequests
        org={org}
        requestsUrl={requestsUrl}
        requests={requests.data}
        onChanged={() => {
          requests.refetch();
          deployments.refetch();
        }}
      />

      <section aria-labelledby="deployments-h" className="flex flex-col gap-3.5">
        <h2 id="deployments-h" className="text-[17px] font-semibold">
          Deployments
        </h2>
        {deployments.loading && !deployments.data && <Loading />}
        <ErrorText error={deployments.error} />
        {deployments.data?.length === 0 && (
          <p className="rounded-xl border border-zinc-200 bg-white p-5 text-zinc-600">
            Nothing is deployed yet. Use “Deploy…” on a release below.
          </p>
        )}
        {!!deployments.data?.length && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(330px,1fr))] gap-4">
            {deployments.data.map((d) => (
              <DeploymentCard
                key={`${d.environment}/${d.channel}/${d.platform}/${d.runtimeVersion}`}
                d={d}
                appUrl={appUrl}
                base={base}
                release={releases.find((r) => r.id === d.currentReleaseId)}
                onChanged={deployments.refetch}
              />
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="releases-h" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="releases-h" className="text-[17px] font-semibold">
            Releases
          </h2>
          <span className="text-[13px] text-zinc-600">
            Made with{' '}
            <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono">ota release</code>
          </span>
        </div>
        {first.loading && !first.data && <Loading />}
        <ErrorText error={first.error} />
        {first.data && releases.length === 0 && (
          <p className="rounded-xl border border-zinc-200 bg-white p-5 text-zinc-600">
            No releases yet. Run <code className="font-mono">ota release</code> in the app’s folder
            to publish one.
          </p>
        )}
        {releases.length > 0 && (
          <ReleaseTable releases={releases} base={base} onDeploy={setDeploying} />
        )}
        <ErrorText error={moreError} />
        {cursor && (
          <div className="flex justify-center">
            <Button onClick={() => void loadMore()} disabled={loadingMore}>
              Load more
            </Button>
          </div>
        )}
      </section>
      <RecentEvents appUrl={appUrl} />
      {deploying && (
        <DeployDialog
          appUrl={appUrl}
          release={deploying}
          onClose={() => setDeploying(undefined)}
          onDone={() => {
            setDeploying(undefined);
            deployments.refetch();
            requests.refetch();
          }}
        />
      )}
    </>
  );
}
