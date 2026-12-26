'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  Button,
  Card,
  ErrorText,
  inputClass,
  Loading,
  NotFound,
  PageTitle,
} from '../../../../../components/ui';
import { api, fieldError } from '../../../../../lib/api';
import { FRAMEWORK_LABEL, PLATFORM_LABEL } from '../../../../../lib/format';
import type { App, Framework, Platform } from '../../../../../lib/types';
import { isNotFound, useApi } from '../../../../../lib/use-api';

const FIELDS = ['name', 'slug', 'framework', 'platforms'];

/** `/o/:org/p/:project`: the project's apps, and a form to create one. */
export default function ProjectPage() {
  const { org, project } = useParams<{ org: string; project: string }>();
  const appsUrl = `/v1/orgs/${org}/projects/${project}/apps`;
  const apps = useApi<App[]>(appsUrl);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [framework, setFramework] = useState<Framework>('react-native');
  const [platforms, setPlatforms] = useState<Platform[]>(['android', 'ios']);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);

  if (isNotFound(apps.error)) return <NotFound />;

  const toggle = (p: Platform) =>
    setPlatforms((ps) => (ps.includes(p) ? ps.filter((x) => x !== p) : [...ps, p]));

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      const body = {
        name,
        slug,
        framework,
        platforms: (['android', 'ios'] as const).filter((p) => platforms.includes(p)),
      };
      await api(appsUrl, { method: 'POST', body: JSON.stringify(body) });
      setName('');
      setSlug('');
      apps.refetch();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle sub={<span className="font-mono text-[13px]">{project}</span>}>Apps</PageTitle>
      {apps.loading && !apps.data && <Loading />}
      <ErrorText error={apps.error} />
      {apps.data?.length === 0 && (
        <p className="text-zinc-600">
          No apps yet. Create one below, then run <code>ota init</code> in it.
        </p>
      )}
      {!!apps.data?.length && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
          {apps.data.map((a) => (
            <li key={a.slug}>
              <Card>
                <Link
                  href={`/o/${org}/p/${project}/a/${a.slug}`}
                  className="text-[15px] font-semibold"
                >
                  {a.name}
                </Link>
                <p className="mt-1 text-zinc-600">
                  {FRAMEWORK_LABEL[a.framework]} ·{' '}
                  {a.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Card>
        <h2 className="mb-3 text-base font-semibold">Create an app</h2>
        <form onSubmit={(e) => void create(e)} className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="app-name" className="font-medium">
              Name
            </label>
            <input
              id="app-name"
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <ErrorText error={fieldError(error, 'name')} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="app-slug" className="font-medium">
              Slug
            </label>
            <input
              id="app-slug"
              className={inputClass}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              required
            />
            <ErrorText error={fieldError(error, 'slug')} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="app-framework" className="font-medium">
              Framework
            </label>
            <select
              id="app-framework"
              className={inputClass}
              value={framework}
              onChange={(e) => setFramework(e.target.value as Framework)}
            >
              <option value="react-native">React Native</option>
              <option value="expo">Expo</option>
            </select>
          </div>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 font-medium">Platforms</legend>
            <div className="flex min-h-10 items-center gap-4">
              {(['android', 'ios'] as const).map((p) => (
                <label key={p} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={platforms.includes(p)}
                    onChange={() => toggle(p)}
                  />
                  {PLATFORM_LABEL[p]}
                </label>
              ))}
            </div>
            <ErrorText error={fieldError(error, 'platforms')} />
          </fieldset>
          <Button type="submit" variant="primary" disabled={busy}>
            Create app
          </Button>
        </form>
        {error !== undefined && !FIELDS.some((f) => fieldError(error, f)) && (
          <div className="mt-2">
            <ErrorText error={error} />
          </div>
        )}
      </Card>
    </>
  );
}
