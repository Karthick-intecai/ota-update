import type { Tx } from '../db/client';
import type { releases } from '../db/schema';

/** Queues patch jobs for a newly committed release. Placeholder until the patch worker (Task 9). */
export function enqueuePatchJobs(_tx: Tx, _release: typeof releases.$inferSelect): Promise<number> {
  return Promise.resolve(0);
}
