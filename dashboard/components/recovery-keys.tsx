'use client';

import { hasCode } from '../lib/api';
import { isNotFound, useApi } from '../lib/use-api';
import { Card, ErrorText, Loading, Table } from './ui';

const DAY_MS = 86_400_000;
/** A holder should prove their file every 6 months. */
const CHECK_EVERY_DAYS = 182;
/** Expo certificates turn amber this many days before they expire. */
const WARN_DAYS = 60;

export interface RecoveryHolder {
  holder: number;
  ed25519PublicKey: string;
  lastCheckedAt: string | null;
  createdAt: string;
}
export interface RecoverySet {
  holders: RecoveryHolder[];
}

/** Never proven, or last proven more than 6 months ago. */
export function checkDue(lastCheckedAt: string | null, now = Date.now()): boolean {
  return !lastCheckedAt || now - new Date(lastCheckedAt).getTime() > CHECK_EVERY_DAYS * DAY_MS;
}

/** The organization's recovery set; `none` when it has none (or the caller can't see it). */
export function useRecoverySet(org: string) {
  const r = useApi<RecoverySet>(`/v1/orgs/${org}/recovery`);
  const none = hasCode(r.error, 'no_recovery_set') || isNotFound(r.error);
  return { ...r, none, error: none ? undefined : r.error };
}

/** The "Recovery keys" section of organization settings: holders, last check, check due. */
export function RecoveryKeys({ org }: { org: string }) {
  const set = useRecoverySet(org);
  return (
    <section aria-labelledby="recovery-heading">
      <Card>
        <h2 id="recovery-heading" className="mb-1 text-base font-semibold">
          Recovery keys
        </h2>
        <p className="mb-4 text-zinc-600">
          Two offline files, kept by two people. They move phones to a new signing key if one is
          stolen or lost, without a store release.
        </p>
        {set.loading && !set.data && !set.none && <Loading />}
        <ErrorText error={set.error} />
        {set.none && (
          <div>
            <p className="font-medium">No recovery keys</p>
            <p className="mt-1 text-zinc-600">
              The owner runs <code className="font-mono">ota recovery init</code> on their laptop.
            </p>
          </div>
        )}
        {set.data && !set.none && (
          <Table minWidth={480}>
            <caption className="sr-only">Recovery holders</caption>
            <thead>
              <tr>
                <th scope="col">Holder</th>
                <th scope="col">Last proven</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {set.data.holders.map((h) => {
                const due = checkDue(h.lastCheckedAt);
                return (
                  <tr key={h.holder}>
                    <td>Holder {h.holder}</td>
                    <td className="text-zinc-600">
                      {h.lastCheckedAt ? new Date(h.lastCheckedAt).toLocaleDateString() : 'Never'}
                    </td>
                    <td>
                      {due ? (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-800">
                          Check due
                        </span>
                      ) : (
                        <span className="text-zinc-600">OK</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {set.data && !set.none && set.data.holders.some((h) => checkDue(h.lastCheckedAt)) && (
          <p className="mt-3 text-zinc-600">
            Each holder runs{' '}
            <code className="font-mono">ota recovery check --file &lt;their file&gt;</code>.
          </p>
        )}
      </Card>
    </section>
  );
}

export interface RecoveryKeyFields {
  custody: 'managed' | 'customer';
  status: string;
  serial?: number | null;
  certificateNotAfter?: string | null;
}

/** The app settings "Recovery" cell for a key: null for keys recovery doesn't cover. */
export function recoveryLabel(
  k: RecoveryKeyFields,
  now = Date.now(),
): { text: string; className: string } | null {
  if (k.custody !== 'managed' || k.status !== 'active') return null;
  if (k.serial == null) return { text: 'Not certified', className: 'text-zinc-600' };
  if (k.certificateNotAfter) {
    const days = Math.floor((new Date(k.certificateNotAfter).getTime() - now) / DAY_MS);
    if (days < 0) return { text: 'Expired', className: 'font-medium text-red-700' };
    if (days <= WARN_DAYS) {
      return {
        text: `Expires in ${days} day${days === 1 ? '' : 's'}`,
        className: 'font-medium text-amber-700',
      };
    }
  }
  return { text: `Serial ${k.serial}, protected`, className: 'text-zinc-900' };
}
