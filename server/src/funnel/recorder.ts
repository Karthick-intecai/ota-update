/**
 * Update funnel recording (Phase 2.6 spec §4 and §8). Called from the device routes inside their
 * tenant transaction (in a savepoint, so a failure here never fails the device's answer) and from
 * the asset route. Every write is an upsert that only fills an empty timestamp (`do update … where
 * … is null`), so a repeat check locks the row but writes no new version.
 */
import { sql } from 'drizzle-orm';
import { type Db, type Tx, withTenant } from '../db/client';
import { funnelCleanupOrgs } from '../db/definer';

export type Platform = 'android' | 'ios';

export interface CheckFacts {
  orgId: string;
  appId: string;
  platform: Platform;
  runtimeVersion: string;
  deviceId: string;
  /** The environment and channel the device checked (its deployment, for the failed rule). */
  environment: string;
  channel: string;
  /** The release the device says it runs (`currentUpdateId` / `expo-current-update-id`). */
  currentReleaseId?: string;
  /** The release this check answered with (kind `release` only). */
  offeredReleaseId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Records what one update check says: offered, running, and the engine's own fallback (failed). */
export async function recordCheck(tx: Tx, f: CheckFacts): Promise<void> {
  if (!f.deviceId) return;
  if (f.offeredReleaseId) {
    await tx.execute(sql`
      insert into release_devices (org_id, release_id, device_id, offered_at)
      values (${f.orgId}, ${f.offeredReleaseId}, ${f.deviceId}, now())
      on conflict (release_id, device_id)
      do update set offered_at = excluded.offered_at
       where release_devices.offered_at is null`);
  }

  // The current release counts only if it is a committed release of this app, platform and
  // runtime (§8.1); anything else (Expo's embedded id, garbage, another app's id) is "not a release".
  let current: { id: string; sequence: number } | undefined;
  if (f.currentReleaseId && UUID_RE.test(f.currentReleaseId)) {
    const [row] = (
      await tx.execute(sql`
        select id, sequence from releases
         where id = ${f.currentReleaseId} and app_id = ${f.appId} and platform = ${f.platform}
           and runtime_version = ${f.runtimeVersion} and status = 'committed'`)
    ).rows as { id: string; sequence: string }[];
    if (row) current = { id: row.id, sequence: Number(row.sequence) };
  }
  if (current) {
    await tx.execute(sql`
      insert into release_devices (org_id, release_id, device_id, running_at)
      values (${f.orgId}, ${current.id}, ${f.deviceId}, now())
      on conflict (release_id, device_id)
      do update set running_at = excluded.running_at
       where release_devices.running_at is null`);
  }

  // Failed (§8.2): the device ran R and now reports something other than R or a newer release,
  // while R is still the current, not rolled-back release of the deployment this device checked
  // (its environment, channel, platform and runtime). A rollback there is never a failure, even
  // when R stays live on another channel.
  await tx.execute(sql`
    update release_devices rd set failed_at = now()
      from releases r
     where rd.release_id = r.id and rd.device_id = ${f.deviceId} and rd.org_id = ${f.orgId}
       and rd.running_at is not null and rd.failed_at is null
       and r.app_id = ${f.appId} and r.platform = ${f.platform}
       and r.runtime_version = ${f.runtimeVersion}
       and r.id is distinct from ${current?.id ?? null}::uuid
       and (${current?.sequence ?? null}::bigint is null or r.sequence > ${current?.sequence ?? null}::bigint)
       and exists (select 1 from deployments d
                     join channels c on c.id = d.channel_id
                     join environments e on e.id = c.environment_id
                    where d.current_release_id = r.id and d.rolled_back_at is null
                      and e.app_id = ${f.appId} and e.name = ${f.environment}
                      and c.name = ${f.channel} and d.platform = ${f.platform}
                      and d.runtime_version = ${f.runtimeVersion})`);
}

/**
 * Counts one download of a launch file (§8.5): the newest committed release of the app (and of
 * `platform`, when known) whose launch file has this hash. Other files count nothing.
 */
export async function recordDownload(
  tx: Tx,
  f: { orgId: string; appId: string; sha256: string; platform?: Platform },
): Promise<void> {
  await tx.execute(sql`
    insert into release_downloads (org_id, release_id, day, count)
    select ${f.orgId}, r.id, current_date, 1
      from release_files rf join releases r on r.id = rf.release_id
     where rf.org_id = ${f.orgId} and rf.sha256 = ${f.sha256} and rf.role = 'launch'
       and r.app_id = ${f.appId} and r.status = 'committed'
       and (${f.platform ?? null}::text is null or r.platform = ${f.platform ?? null}::text)
     order by r.sequence desc
     limit 1
    on conflict (release_id, day) do update set count = release_downloads.count + 1`);
}

/** Deletes funnel rows older than the retention, one organization at a time under its tenant. */
export async function cleanupFunnel(
  db: Db,
  olderThanDays = 90,
): Promise<{ devices: number; downloads: number }> {
  const days = Math.max(1, Math.floor(olderThanDays));
  const total = { devices: 0, downloads: 0 };
  for (const orgId of await funnelCleanupOrgs(db, days)) {
    await withTenant(db, orgId, async (tx) => {
      const d = await tx.execute(sql`
        delete from release_devices
         where coalesce(offered_at, running_at, failed_at) < now() - make_interval(days => ${days})`);
      const w = await tx.execute(
        sql`delete from release_downloads where day < current_date - ${days}::int`,
      );
      total.devices += d.rowCount ?? 0;
      total.downloads += w.rowCount ?? 0;
    });
  }
  return total;
}
