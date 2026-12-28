'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { useState } from 'react';
import { api, hasCode } from '../lib/api';
import { signInPath, type Me } from '../lib/session';
import { Button, ErrorText, inputClass, Loading } from './ui';
import { useApi } from '../lib/use-api';

type Access = 'admins' | 'selected' | 'developers';

interface Rules {
  releaseAccess: Access;
  requireApproval: boolean;
  releasers: { userId: string; email: string; name: string }[];
}

interface Member {
  userId: string;
  email: string;
  name: string;
  role: string;
}

const ENVS = ['development', 'staging', 'production'] as const;

const ACCESS_LABELS: Record<Access, string> = {
  admins: 'Admins and owner',
  selected: 'Admins, owner and chosen developers',
  developers: 'All developers',
};

/**
 * App settings → Release rules (release rules spec): per environment, who can release there and
 * whether developer and CI releases wait for an owner or admin to approve them.
 */
export function ReleaseRules() {
  const { org } = useParams<{ org: string }>();
  const me = useApi<Me>('/v1/me');
  const members = useApi<Member[]>(`/v1/orgs/${org}/members`);
  const role = me.data?.orgs.find((o) => o.slug === org)?.role;
  const canEdit = role === 'owner' || role === 'admin';
  const developers = (members.data ?? []).filter((m) => m.role === 'developer');

  return (
    <section aria-labelledby="rules-h" className="flex flex-col gap-3">
      <h2 id="rules-h" className="text-[17px] font-semibold">
        Release rules
      </h2>
      <p className="text-zinc-600">
        Who can release to each environment, and whether their releases wait for approval. Releases
        by an owner or admin always go live directly; rollout changes, pause and rollback never
        wait.
      </p>
      {ENVS.map((env) => (
        <EnvRules key={env} env={env} canEdit={canEdit} developers={developers} />
      ))}
    </section>
  );
}

function EnvRules({
  env,
  canEdit,
  developers,
}: {
  env: (typeof ENVS)[number];
  canEdit: boolean;
  developers: Member[];
}) {
  const { org, project, app } = useParams<{ org: string; project: string; app: string }>();
  const pathname = usePathname();
  const url = `/v1/orgs/${org}/projects/${project}/apps/${app}/environments/${env}/rules`;
  const rules = useApi<Rules>(url);
  const name = `${env} release rules`;
  return (
    <fieldset
      aria-label={name}
      className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-white p-4"
    >
      <legend className="sr-only">{name}</legend>
      <h3 className="font-semibold capitalize">{env}</h3>
      {!rules.data && !rules.error && <Loading />}
      <ErrorText error={rules.error} />
      {rules.data && (
        <EnvForm
          env={env}
          url={url}
          initial={rules.data}
          canEdit={canEdit}
          developers={developers}
          signIn={signInPath(pathname)}
        />
      )}
    </fieldset>
  );
}

/** The editable rules of one environment, starting from what the server holds. */
function EnvForm({
  env,
  url,
  initial,
  canEdit,
  developers,
  signIn,
}: {
  env: string;
  url: string;
  initial: Rules;
  canEdit: boolean;
  developers: Member[];
  signIn: string;
}) {
  const [access, setAccess] = useState<Access>(initial.releaseAccess);
  const [approval, setApproval] = useState(initial.requireApproval);
  const [picked, setPicked] = useState<string[]>(initial.releasers.map((r) => r.userId));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();

  async function save() {
    setSaving(true);
    setSaved(false);
    setError(undefined);
    try {
      await api(url, {
        method: 'PUT',
        body: JSON.stringify({
          releaseAccess: access,
          requireApproval: approval,
          releaserIds: picked,
        }),
      });
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  const selectId = `access-${env}`;
  const approvalId = `approval-${env}`;
  return (
    <>
      <label htmlFor={selectId} className="flex flex-col gap-1 text-sm">
        Who can release
        <select
          id={selectId}
          className={inputClass}
          value={access}
          disabled={!canEdit}
          onChange={(e) => {
            setAccess(e.target.value as Access);
            setSaved(false);
          }}
        >
          {(Object.keys(ACCESS_LABELS) as Access[]).map((a) => (
            <option key={a} value={a}>
              {ACCESS_LABELS[a]}
            </option>
          ))}
        </select>
      </label>
      {access === 'selected' && (
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-zinc-600">Developers who can release here:</span>
          {developers.length === 0 && (
            <span className="text-zinc-500">No developers in this organization yet.</span>
          )}
          {developers.map((d) => (
            <label key={d.userId} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={picked.includes(d.userId)}
                disabled={!canEdit}
                onChange={(e) => {
                  setPicked((p) =>
                    e.target.checked ? [...p, d.userId] : p.filter((id) => id !== d.userId),
                  );
                  setSaved(false);
                }}
              />
              <span>{d.name || d.email}</span>
            </label>
          ))}
        </div>
      )}
      <label htmlFor={approvalId} className="flex items-center gap-2 text-sm">
        <input
          id={approvalId}
          type="checkbox"
          role="switch"
          checked={approval}
          disabled={!canEdit}
          onChange={(e) => {
            setApproval(e.target.checked);
            setSaved(false);
          }}
        />
        Require approval
      </label>
      <p className="text-xs text-zinc-500">
        When on, releases by developers and CI tokens wait until an owner or admin approves them.
      </p>
      {canEdit && (
        <div className="flex items-center gap-3">
          <Button onClick={() => void save()} disabled={saving}>
            Save
          </Button>
          {saved && <span className="text-sm text-green-700">Saved.</span>}
        </div>
      )}
      {hasCode(error, 'reauth_required') ? (
        <p className="text-sm text-red-700">
          Changing release rules needs a recent sign-in. <Link href={signIn}>Sign in again</Link>,
          then save.
        </p>
      ) : (
        <ErrorText error={error} />
      )}
    </>
  );
}
