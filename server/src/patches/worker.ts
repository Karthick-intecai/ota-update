import { execFile } from 'node:child_process';
import { cleanupFunnel } from '../funnel/recorder';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '../db/client';
import { patchDueOrgs } from '../db/definer';
import { patchJobs, patches } from '../db/schema';
import { expireDrafts } from '../releases/releases.service';
import { BlobStore, blobKey, patchKey } from '../storage/blob-store';

const run = promisify(execFile);

/** A patch this size or larger, relative to its target, is not worth sending (spec §6.6). */
export const DROP_RATIO = 0.7;
export const MAX_ATTEMPTS = 3;
const BACKOFF_MS = 30_000;
/** How many organizations one tick looks at. */
const ORGS_PER_TICK = 10;

export type RunResult = 'idle' | 'done' | 'dropped' | 'failed' | 'retry';
type JobRow = typeof patchJobs.$inferSelect;

/** The stored patch from one launch file to another, or null. */
export async function findPatch(
  tx: Tx,
  orgId: string,
  fromSha256: string,
  toSha256: string,
): Promise<{ key: string; sha256: string; size: number } | null> {
  const [row] = await tx
    .select()
    .from(patches)
    .where(
      and(
        eq(patches.orgId, orgId),
        eq(patches.fromSha256, fromSha256),
        eq(patches.toSha256, toSha256),
      ),
    );
  return row
    ? { key: patchKey(orgId, fromSha256, toSha256), sha256: row.patchSha256, size: row.size }
    : null;
}

/**
 * Builds bsdiff patches between launch files (spec §6.6) and expires stale drafts. Each tick asks
 * `patch_due_orgs` which organizations have work, then works inside that organization's
 * row-level-security scope; a job is claimed with `FOR UPDATE SKIP LOCKED`, so workers never share
 * one.
 */
export class PatchWorker {
  private timer: NodeJS.Timeout | null = null;
  private lastFunnelCleanup = 0;
  private running: Promise<unknown> | null = null;
  private readonly bsdiffPath: string;

  constructor(
    private readonly db: Db,
    private readonly store: BlobStore,
    opts: { bsdiffPath?: string } = {},
  ) {
    this.bsdiffPath = opts.bsdiffPath ?? 'bsdiff';
  }

  async runOnce(now: Date = new Date()): Promise<RunResult> {
    for (const orgId of await patchDueOrgs(this.db, ORGS_PER_TICK)) {
      await withTenant(this.db, orgId, (tx) => expireDrafts(tx, this.store, now));
      const result = await withTenant(this.db, orgId, async (tx) => {
        const [job] = await tx
          .select()
          .from(patchJobs)
          .where(and(eq(patchJobs.status, 'queued'), lte(patchJobs.runAfter, now)))
          .orderBy(asc(patchJobs.runAfter))
          .limit(1)
          .for('update', { skipLocked: true });
        return job ? this.process(tx, job, now) : null;
      });
      if (result) return result;
    }
    return 'idle';
  }

  /** Deletes funnel rows past retention (spec Phase 2.6 §8.9), at most once a day; true if it ran. */
  async cleanFunnelIfDue(now: Date = new Date()): Promise<boolean> {
    if (now.getTime() - this.lastFunnelCleanup < 24 * 3600_000) return false;
    this.lastFunnelCleanup = now.getTime();
    await cleanupFunnel(this.db);
    return true;
  }

  /** Runs `runOnce` every `intervalMs` until `stop`, never two at once. */
  start(intervalMs = 5000): void {
    if (this.timer) return;
    const tick = async () => {
      this.running = this.cleanFunnelIfDue()
        .then(() => this.runOnce())
        .catch((err: unknown) => console.error('patch worker:', err));
      await this.running;
      this.running = null;
      if (this.timer) this.timer = setTimeout(() => void tick(), intervalMs);
    };
    this.timer = setTimeout(() => void tick(), intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  private async process(tx: Tx, job: JobRow, now: Date): Promise<RunResult> {
    const attempts = job.attempts + 1;
    try {
      const [from, to] = await Promise.all([
        this.store.get(blobKey(job.orgId, job.fromSha256)),
        this.store.get(blobKey(job.orgId, job.toSha256)),
      ]);
      if (!from) throw new Error(`source blob ${job.fromSha256} is missing`);
      if (!to) throw new Error(`target blob ${job.toSha256} is missing`);
      const patch = await this.diff(from, to);
      if (patch.length >= to.length * DROP_RATIO) {
        await this.finish(tx, job, { status: 'dropped', attempts });
        return 'dropped';
      }
      await this.store.put(patchKey(job.orgId, job.fromSha256, job.toSha256), patch);
      await tx
        .insert(patches)
        .values({
          orgId: job.orgId,
          fromSha256: job.fromSha256,
          toSha256: job.toSha256,
          algorithm: 'bsdiff',
          patchSha256: createHash('sha256').update(patch).digest('hex'),
          size: patch.length,
        })
        .onConflictDoNothing();
      await this.finish(tx, job, { status: 'done', attempts });
      return 'done';
    } catch (err) {
      const lastError = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      if (attempts >= MAX_ATTEMPTS) {
        await this.finish(tx, job, { status: 'failed', attempts, lastError });
        return 'failed';
      }
      await this.finish(tx, job, {
        status: 'queued',
        attempts,
        lastError,
        runAfter: new Date(now.getTime() + BACKOFF_MS * 2 ** (attempts - 1)),
      });
      return 'retry';
    }
  }

  private async finish(
    tx: Tx,
    job: JobRow,
    set: { status: JobRow['status']; attempts: number; lastError?: string; runAfter?: Date },
  ): Promise<void> {
    await tx
      .update(patchJobs)
      .set({ ...set, updatedAt: sql`now()` })
      .where(eq(patchJobs.id, job.id));
  }

  private async diff(from: Buffer, to: Buffer): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), 'ota-bsdiff-'));
    try {
      await writeFile(join(dir, 'from'), from);
      await writeFile(join(dir, 'to'), to);
      await run(this.bsdiffPath, [join(dir, 'from'), join(dir, 'to'), join(dir, 'patch')]);
      return await readFile(join(dir, 'patch'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
