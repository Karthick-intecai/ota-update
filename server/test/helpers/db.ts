import type { Pool } from 'pg';
import { createDb, type Db } from '../../src/db/client';
import { testEnv } from './env';

/**
 * Database handles for tests, against the test database `ota_server_test` (never the `pnpm dev`
 * database). One pool per role per test file, created on first use; call `closeDbs()` in
 * `afterAll`.
 */
const handles = new Map<'owner' | 'app', { db: Db; pool: Pool }>();

function handle(role: 'owner' | 'app'): { db: Db; pool: Pool } {
  let h = handles.get(role);
  if (!h) {
    const env = testEnv();
    h = createDb(role === 'owner' ? env.DATABASE_OWNER_URL! : env.DATABASE_URL!);
    handles.set(role, h);
  }
  return h;
}

/** `ota_owner`: owns the tables. FORCE ROW LEVEL SECURITY still applies to it. */
export const ownerDb = (): Db => handle('owner').db;

/** `ota_app`: what the server connects as. */
export const appDb = (): Db => handle('app').db;

/** Empties every table in schema public, as `ota_owner` (TRUNCATE is not subject to RLS). */
export async function resetDb(): Promise<void> {
  const { pool } = handle('owner');
  const { rows } = await pool.query<{ name: string }>(
    `select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`,
  );
  if (rows.length === 0) return;
  await pool.query(`truncate ${rows.map((r) => `public.${r.name}`).join(', ')} cascade`);
}

export async function closeDbs(): Promise<void> {
  const pools = [...handles.values()].map((h) => h.pool);
  handles.clear();
  await Promise.all(pools.map((p) => p.end()));
}
