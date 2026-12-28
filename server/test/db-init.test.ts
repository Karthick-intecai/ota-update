import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { initDatabase } from '../src/db/init';
import { MIGRATIONS_FOLDER } from '../src/db/migrate';
import { composeSuperuserUrl } from '../src/db/setup-roles';
import { testEnv } from './helpers/env';

const env = testEnv();
const DB_NAME = 'ota_init_check';
const superuserUrl = composeSuperuserUrl(env);
const opts = {
  superuserUrl,
  database: DB_NAME,
  ownerPassword: env.OTA_OWNER_PASSWORD!,
  appPassword: env.OTA_APP_PASSWORD!,
};

async function q<T = Record<string, unknown>>(url: string, text: string): Promise<T[]> {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text)).rows as T[];
  } finally {
    await c.end();
  }
}
const dropDb = () => q(superuserUrl, `drop database if exists ${DB_NAME} with (force)`);
function urlAs(user: string, password: string): string {
  const u = new URL(superuserUrl);
  u.username = user;
  u.password = password;
  u.pathname = `/${DB_NAME}`;
  return u.toString();
}

beforeAll(dropDb);
afterAll(dropDb);

test('creates the database owned by ota_owner and applies every migration', async () => {
  await initDatabase(opts);
  const [db] = await q<{ owner: string }>(
    superuserUrl,
    `select pg_get_userbyid(datdba) as owner from pg_database where datname = '${DB_NAME}'`,
  );
  expect(db?.owner).toBe('ota_owner');
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'));
  const rows = await q(
    urlAs('ota_owner', opts.ownerPassword),
    'select 1 from drizzle.__drizzle_migrations',
  );
  expect(rows.length).toBe(journal.entries.length);
});

test('ota_app connects to it, is not a superuser and cannot bypass RLS', async () => {
  const [me] = await q<{ rolsuper: boolean; rolbypassrls: boolean }>(
    urlAs('ota_app', opts.appPassword),
    'select rolsuper, rolbypassrls from pg_roles where rolname = current_user',
  );
  expect(me).toEqual({ rolsuper: false, rolbypassrls: false });
});

test('running it again is a no-op that does not throw', async () => {
  await initDatabase(opts);
  await initDatabase(opts);
  const rows = await q(urlAs('ota_app', opts.appPassword), 'select 1 as ok');
  expect(rows).toEqual([{ ok: 1 }]);
});

test('skipMigrations creates roles and an empty database, no migrations (restore path)', async () => {
  await dropDb();
  await initDatabase({ ...opts, skipMigrations: true });
  const tables = await q(
    urlAs('ota_owner', opts.ownerPassword),
    "select 1 from information_schema.tables where table_schema in ('public', 'drizzle')",
  );
  expect(tables).toEqual([]);
  await initDatabase(opts); // then the normal init migrates it
});

test('creates no test database', async () => {
  const rows = await q(superuserUrl, `select 1 from pg_database where datname = '${DB_NAME}_test'`);
  expect(rows).toEqual([]);
});
