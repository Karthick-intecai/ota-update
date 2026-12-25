import { defineConfig } from 'drizzle-kit';

/**
 * `pnpm db:generate` writes SQL migrations into ./drizzle from the schema. Hand-written SQL
 * (row-level security, grants) goes in custom migrations: `pnpm db:generate --custom --name <name>`.
 * Migrations are applied by `pnpm db:migrate` (src/db/migrate.ts) as ota_owner.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
});
