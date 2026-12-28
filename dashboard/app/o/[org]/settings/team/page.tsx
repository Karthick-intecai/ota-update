'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../../../../components/confirm-dialog';
import { RecoveryKeys } from '../../../../../components/recovery-keys';
import {
  Button,
  Card,
  ErrorText,
  inputClass,
  Loading,
  NotFound,
  PageTitle,
  Table,
} from '../../../../../components/ui';
import { api, fieldError, hasCode } from '../../../../../lib/api';
import { signInPath, type Me } from '../../../../../lib/session';
import { isNotFound, useApi } from '../../../../../lib/use-api';

type Role = 'owner' | 'admin' | 'developer' | 'viewer';
const INVITE_ROLES = ['admin', 'developer', 'viewer'] as const;
const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  developer: 'Developer',
  viewer: 'Viewer',
};

interface Member {
  userId: string;
  email: string;
  name: string;
  role: Role;
  /** Sent to admins and owners only. */
  twoFactorEnabled?: boolean;
}
interface OrgView {
  name: string;
  requireTwoFactor: boolean;
}
interface Invitation {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
}

/** `/o/:org/settings/team`: members and roles, invitations, transfer of ownership (spec §5). */
export default function TeamPage() {
  const { org } = useParams<{ org: string }>();
  const base = `/v1/orgs/${org}`;
  const me = useApi<Me>('/v1/me');
  const members = useApi<Member[]>(`${base}/members`);
  const orgView = useApi<OrgView>(base);
  const [securityError, setSecurityError] = useState<unknown>();
  const invitations = useApi<Invitation[]>(`${base}/invitations`);
  const [error, setError] = useState<unknown>();
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<(typeof INVITE_ROLES)[number]>('developer');
  const [inviteError, setInviteError] = useState<unknown>();
  const [removing, setRemoving] = useState<Member>();
  const [newOwner, setNewOwner] = useState('');
  const [demoteSelf, setDemoteSelf] = useState(false);
  const [transferring, setTransferring] = useState(false);

  if (isNotFound(members.error)) return <NotFound />;

  const myRole = me.data?.orgs.find((o) => o.slug === org)?.role;
  const canManage = myRole === 'owner' || myRole === 'admin';
  const isOwner = myRole === 'owner';

  async function act(path: string, init: RequestInit, after: () => void) {
    setError(undefined);
    try {
      await api(path, init);
      after();
    } catch (e) {
      setError(e);
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInviteError(undefined);
    try {
      await api(`${base}/invitations`, {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase(), role: inviteRole }),
      });
      setEmail('');
      invitations.refetch();
    } catch (e) {
      setInviteError(e);
    }
  }

  const others = (members.data ?? []).filter((m) => m.userId !== me.data?.user.id);
  const showTwoFactor = (members.data ?? []).some((m) => m.twoFactorEnabled !== undefined);

  async function setRequireTwoFactor(on: boolean) {
    setSecurityError(undefined);
    try {
      await api(`${base}/security`, {
        method: 'PATCH',
        body: JSON.stringify({ requireTwoFactor: on }),
      });
      orgView.refetch();
    } catch (e) {
      setSecurityError(e);
    }
  }

  return (
    <>
      <PageTitle>Team</PageTitle>
      <ErrorText error={error} />
      {canManage && (
        <Card>
          <h2 className="mb-3 text-base font-semibold">Invite someone</h2>
          <form onSubmit={(e) => void invite(e)} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="inv-email" className="font-medium">
                Email
              </label>
              <input
                id="inv-email"
                type="email"
                className={`${inputClass} w-72`}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <ErrorText error={fieldError(inviteError, 'email')} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="inv-role" className="font-medium">
                Invite role
              </label>
              <select
                id="inv-role"
                className={inputClass}
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as (typeof INVITE_ROLES)[number])}
              >
                {INVITE_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" variant="primary">
              Send invitation
            </Button>
          </form>
          {!fieldError(inviteError, 'email') && (
            <div className="mt-2">
              <ErrorText error={inviteError} />
            </div>
          )}
        </Card>
      )}
      {isOwner && orgView.data && (
        <Card className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">Security</h2>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={orgView.data.requireTwoFactor}
              onChange={(e) => void setRequireTwoFactor(e.target.checked)}
            />
            Require two-factor authentication for all members
          </label>
          <p className="text-[13px] text-zinc-600">
            Members without it can’t open this organization or use their CLI tokens here until they
            set it up. CI tokens are not affected.
          </p>
          {securityError !== undefined &&
            (hasCode(securityError, 'reauth_required') ? (
              <p role="alert" className="text-sm text-red-700">
                For your security, sign in again to change this.{' '}
                <Link href={signInPath(`/o/${org}/settings/team`)}>Sign in again</Link>
              </p>
            ) : (
              <>
                <ErrorText error={securityError} />
                {hasCode(securityError, 'two_factor_needed_first') && (
                  <Link href="/account/security">Set up two-factor</Link>
                )}
              </>
            ))}
        </Card>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-[17px] font-semibold">Members</h2>
        {members.loading && !members.data && <Loading />}
        {members.data && (
          <Table minWidth={560}>
            <caption className="sr-only">Members</caption>
            <thead>
              <tr>
                <th scope="col">Member</th>
                <th scope="col">Role</th>
                {showTwoFactor && <th scope="col">2FA</th>}
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members.data.map((m) => (
                <tr key={m.userId}>
                  <td>
                    <div className="font-medium">{m.name}</div>
                    <div className="text-[13px] text-zinc-600">{m.email}</div>
                  </td>
                  <td>
                    {canManage && m.role !== 'owner' ? (
                      <select
                        aria-label={`Role for ${m.email}`}
                        className={inputClass}
                        value={m.role}
                        onChange={(e) =>
                          void act(
                            `${base}/members/${m.userId}`,
                            { method: 'PATCH', body: JSON.stringify({ role: e.target.value }) },
                            members.refetch,
                          )
                        }
                      >
                        {INVITE_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      ROLE_LABEL[m.role]
                    )}
                  </td>
                  {showTwoFactor && <td>{m.twoFactorEnabled ? 'On' : 'Off'}</td>}
                  <td>
                    {canManage && m.role !== 'owner' && (
                      <Button variant="dangerLink" onClick={() => setRemoving(m)}>
                        Remove…
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-[17px] font-semibold">Pending invitations</h2>
        {invitations.data?.length === 0 && <p className="text-zinc-600">None.</p>}
        {!!invitations.data?.length && (
          <Table minWidth={560}>
            <caption className="sr-only">Pending invitations</caption>
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Expires</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invitations.data.map((i) => (
                <tr key={i.id}>
                  <td>{i.email}</td>
                  <td>{ROLE_LABEL[i.role]}</td>
                  <td className="text-zinc-600">
                    {new Date(i.expiresAt).toLocaleDateString('en-US')}
                  </td>
                  <td className="flex gap-3">
                    {canManage && (
                      <>
                        <Button
                          variant="link"
                          onClick={() =>
                            void act(
                              `${base}/invitations/${i.id}/resend`,
                              { method: 'POST' },
                              invitations.refetch,
                            )
                          }
                        >
                          Resend
                        </Button>
                        <Button
                          variant="dangerLink"
                          onClick={() =>
                            void act(
                              `${base}/invitations/${i.id}`,
                              { method: 'DELETE' },
                              invitations.refetch,
                            )
                          }
                        >
                          Revoke
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
      {isOwner && others.length > 0 && (
        <Card className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Transfer ownership</h2>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-owner" className="font-medium">
                New owner
              </label>
              <select
                id="new-owner"
                className={inputClass}
                value={newOwner}
                onChange={(e) => setNewOwner(e.target.value)}
              >
                <option value="">Choose a member</option>
                {others.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name} ({m.email})
                  </option>
                ))}
              </select>
            </div>
            <label className="flex min-h-10 items-center gap-1.5">
              <input
                type="checkbox"
                checked={demoteSelf}
                onChange={(e) => setDemoteSelf(e.target.checked)}
              />
              Make me an admin afterwards
            </label>
            <Button variant="danger" disabled={!newOwner} onClick={() => setTransferring(true)}>
              Transfer ownership…
            </Button>
          </div>
        </Card>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.email}?`}
          confirmLabel="Remove"
          onClose={() => setRemoving(undefined)}
          onConfirm={() => {
            const m = removing;
            setRemoving(undefined);
            void act(`${base}/members/${m.userId}`, { method: 'DELETE' }, members.refetch);
          }}
        >
          They lose access to this organization at once.
        </ConfirmDialog>
      )}
      {transferring && (
        <ConfirmDialog
          title="Transfer ownership?"
          confirmLabel="Transfer"
          onClose={() => setTransferring(false)}
          onConfirm={() => {
            setTransferring(false);
            void act(
              `${base}/transfer-ownership`,
              { method: 'POST', body: JSON.stringify({ userId: newOwner, demoteSelf }) },
              () => {
                members.refetch();
                me.refetch();
              },
            );
          }}
        >
          {others.find((m) => m.userId === newOwner)?.email} becomes the owner.
          {demoteSelf ? ' You become an admin.' : ' You stay an owner too.'}
        </ConfirmDialog>
      )}
      <p className="text-[13px] text-zinc-600">Invitations expire after 7 days.</p>
      <RecoveryKeys org={org} />
    </>
  );
}
