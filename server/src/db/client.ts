import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface PoolOptions {
  /** Most connections open at once. Default 10. */
  max?: number;
  /**
   * How long a query waits for a free connection before it fails, in ms. Default 10 000. pg's own
   * default (0) waits forever, so an exhausted pool would hang every request instead of failing.
   */
  connectionTimeoutMillis?: number;
}

/** A connection pool and its Drizzle handle. The server passes `DATABASE_URL` (ota_app). */
export function createDb(url: string, options: PoolOptions = {}): { db: Db; pool: Pool } {
  const pool = new Pool({
    connectionString: url,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 10_000,
  });
  return { db: drizzle(pool, { schema }), pool };
}

/**
 * Runs `fn` in one transaction scoped to organization `orgId`: `ota.org_id` is set for this
 * transaction only (`set_config(…, true)` is `SET LOCAL`), so row-level security shows and accepts
 * that organization's rows and nothing else. Call it only after the caller's membership or token
 * scope has been checked.
 */
export function withTenant<T>(db: Db, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('ota.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

/** Runs `fn` in one transaction without a tenant, for writes to global tables. */
export function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
