import { and, desc, eq, lt } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { patchJobs, releaseFiles, releases } from '../db/schema';
import type { ReleaseRow } from '../releases/releases.service';

/** How many earlier releases each new release gets a patch from (spec §6.6). */
export const PATCH_SOURCES = 3;

const launchSha = async (tx: Tx, releaseId: string): Promise<string | null> => {
  const [row] = await tx
    .select({ sha256: releaseFiles.sha256 })
    .from(releaseFiles)
    .where(and(eq(releaseFiles.releaseId, releaseId), eq(releaseFiles.role, 'launch')));
  return row?.sha256 ?? null;
};

/**
 * Queues patch jobs for a newly committed release: from the launch files of the up-to-3 most
 * recent earlier committed releases of the same app, platform and runtime to this one's. Runs in
 * the commit's org-scoped transaction. Returns how many new jobs were queued.
 */
export async function enqueuePatchJobs(tx: Tx, release: ReleaseRow): Promise<number> {
  const to = await launchSha(tx, release.id);
  if (!to) return 0;
  const earlier = await tx
    .select({ id: releases.id })
    .from(releases)
    .where(
      and(
        eq(releases.appId, release.appId),
        eq(releases.platform, release.platform),
        eq(releases.runtimeVersion, release.runtimeVersion),
        eq(releases.status, 'committed'),
        lt(releases.sequence, release.sequence),
      ),
    )
    .orderBy(desc(releases.sequence))
    .limit(PATCH_SOURCES);
  const froms = new Set<string>();
  for (const r of earlier) {
    const from = await launchSha(tx, r.id);
    if (from && from !== to) froms.add(from);
  }
  if (froms.size === 0) return 0;
  const inserted = await tx
    .insert(patchJobs)
    .values(
      [...froms].map((fromSha256) => ({
        orgId: release.orgId,
        appId: release.appId,
        fromSha256,
        toSha256: to,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: patchJobs.id });
  return inserted.length;
}
