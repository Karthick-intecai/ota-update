'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  Button,
  Card,
  ErrorText,
  Loading,
  NotFound,
  PageTitle,
  inputClass,
} from '../../../components/ui';
import { checkDue, useRecoverySet } from '../../../components/recovery-keys';
import { api, fieldError } from '../../../lib/api';
import type { Me } from '../../../lib/session';
import { isNotFound, useApi } from '../../../lib/use-api';

interface Project {
  id: string;
  slug: string;
  name: string;
}

/** `/o/:org`: the organization's projects, and a form to create one. */
export default function OrgPage() {
  const { org } = useParams<{ org: string }>();
  const projects = useApi<Project[]>(`/v1/orgs/${org}/projects`);
  const me = useApi<Me>('/v1/me');
  const recovery = useRecoverySet(org);
  const role = me.data?.orgs.find((o) => o.slug === org)?.role;
  const recoveryDue =
    (role === 'owner' || role === 'admin') &&
    !recovery.none &&
    (recovery.data?.holders.some((h) => checkDue(h.lastCheckedAt)) ?? false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  if (isNotFound(projects.error)) return <NotFound />;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      await api(`/v1/orgs/${org}/projects`, {
        method: 'POST',
        body: JSON.stringify({ name, slug }),
      });
      setName('');
      setSlug('');
      projects.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle>Projects</PageTitle>
      {recoveryDue && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
          A recovery key check is due.{' '}
          <Link href={`/o/${org}/settings/team`} className="font-medium underline">
            See recovery keys
          </Link>
        </p>
      )}
      {projects.loading && !projects.data && <Loading />}
      <ErrorText error={projects.error} />
      {projects.data && projects.data.length === 0 && (
        <p className="text-zinc-600">No projects yet. Create one below.</p>
      )}
      {projects.data && projects.data.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
          {projects.data.map((p) => (
            <li key={p.id}>
              <Card>
                <Link href={`/o/${org}/p/${p.slug}`} className="text-[15px] font-semibold">
                  {p.name}
                </Link>
                <p className="mt-1 font-mono text-[13px] text-zinc-600">{p.slug}</p>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Card>
        <h2 className="mb-3 text-base font-semibold">Create a project</h2>
        <form onSubmit={(e) => void create(e)} className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="project-name" className="font-medium">
              Name
            </label>
            <input
              id="project-name"
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <ErrorText error={fieldError(error, 'name')} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="project-slug" className="font-medium">
              Slug
            </label>
            <input
              id="project-slug"
              className={inputClass}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              required
            />
            <ErrorText error={fieldError(error, 'slug')} />
          </div>
          <Button type="submit" variant="primary" disabled={busy}>
            Create project
          </Button>
        </form>
        {error !== undefined && !fieldError(error, 'name') && !fieldError(error, 'slug') && (
          <div className="mt-2">
            <ErrorText error={error} />
          </div>
        )}
      </Card>
    </>
  );
}
