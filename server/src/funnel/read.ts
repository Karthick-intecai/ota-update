/** Funnel numbers per release (Phase 2.6 spec §4 "Reading"), one query for a page of releases. */
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client';

export interface Funnel {
  offered: number;
  downloads: number;
  running: number;
  failed: number;
}

export const EMPTY_FUNNEL: Funnel = { offered: 0, downloads: 0, running: 0, failed: 0 };

/** The funnel of each release in `releaseIds` (missing ones are all zero). */
export async function funnelFor(tx: Tx, releaseIds: string[]): Promise<Map<string, Funnel>> {
  const out = new Map<string, Funnel>(releaseIds.map((id) => [id, { ...EMPTY_FUNNEL }]));
  if (releaseIds.length === 0) return out;
  const ids = sql.join(
    releaseIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const devices = (
    await tx.execute(sql`
      select release_id,
             count(offered_at)::int as offered,
             count(running_at)::int as running,
             count(failed_at)::int as failed
        from release_devices where release_id in (${ids}) group by release_id`)
  ).rows as { release_id: string; offered: number; running: number; failed: number }[];
  const downloads = (
    await tx.execute(sql`
      select release_id, sum(count)::int as downloads
        from release_downloads where release_id in (${ids}) group by release_id`)
  ).rows as { release_id: string; downloads: number }[];
  for (const d of devices) {
    Object.assign(out.get(d.release_id)!, {
      offered: d.offered,
      running: d.running,
      failed: d.failed,
    });
  }
  for (const d of downloads) out.get(d.release_id)!.downloads = d.downloads;
  return out;
}
