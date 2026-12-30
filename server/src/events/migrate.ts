import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@clickhouse/client';
import { loadConfig, type Config } from '../config';

/** `server/clickhouse/*.sql`, from `src/events` or the built `dist/events`. */
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'clickhouse');

/**
 * Creates the events database if needed and applies `server/clickhouse/NNNN_*.sql` in order, each
 * once (recorded in `schema_migrations`). Separate from the server's start-up, so the API starts
 * and serves OTA updates even when ClickHouse is down (spec anti-goals).
 */
export async function runClickHouseMigrations(config: Config['clickhouse']): Promise<string[]> {
  const admin = createClient({ url: config.url, username: config.user, password: config.password });
  try {
    await admin.command({ query: `CREATE DATABASE IF NOT EXISTS ${config.database}` });
  } finally {
    await admin.close();
  }
  const client = createClient({
    url: config.url,
    username: config.user,
    password: config.password,
    database: config.database,
  });
  try {
    await client.command({
      query: `CREATE TABLE IF NOT EXISTS schema_migrations
              (name String, applied_at DateTime DEFAULT now()) ENGINE = MergeTree ORDER BY name`,
    });
    const done = new Set(
      (
        await (
          await client.query({ query: 'SELECT name FROM schema_migrations', format: 'JSONEachRow' })
        ).json<{ name: string }>()
      ).map((r) => r.name),
    );
    const applied: string[] = [];
    for (const file of readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      if (done.has(file)) continue;
      await client.command({ query: readFileSync(join(MIGRATIONS_DIR, file), 'utf8') });
      await client.insert({
        table: 'schema_migrations',
        values: [{ name: file }],
        format: 'JSONEachRow',
      });
      applied.push(file);
    }
    return applied;
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  // Same env handling as db:migrate: run with --env-file-if-exists=../infra/.env.
  void (async () => {
    const applied = await runClickHouseMigrations(loadConfig(process.env).clickhouse);
    console.log(`✓ ClickHouse migrations applied (${applied.length} new)`);
  })().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
