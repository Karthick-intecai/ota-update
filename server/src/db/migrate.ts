/**
 * `pnpm --filter @ota/server db:migrate`: applies ./drizzle to the database in DATABASE_OWNER_URL,
 * as ota_owner, who owns the schema and every object in it. The journal goes in schema `drizzle`.
 */
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

/** `server/drizzle`, from both src/db (dev, tests) and dist/db (build). */
export const MIGRATIONS_FOLDER = join(__dirname, '..', '..', 'drizzle');

export async function runMigrations(ownerUrl: string): Promise<void> {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) {
    throw new Error('DATABASE_OWNER_URL is not set: run scripts/setup-env.sh to create infra/.env');
  }
  await runMigrations(url);
  console.log(`✓ migrations applied to ${new URL(url).pathname.slice(1)}`);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
