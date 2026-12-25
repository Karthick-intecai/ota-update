/**
 * Bearer tokens and CLI device login. Token values and codes are never stored: only a SHA-256 hex
 * hash, plus the first 8 characters of a token for display.
 */
import { foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { projects } from './tenancy';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** Tenant table (project-scoped CI tokens), under row-level security. */
export const ciTokens = pgTable(
  'ci_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    scopes: jsonb('scopes').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('ci_tokens_project_id_idx').on(t.projectId),
    foreignKey({
      name: 'ci_tokens_project_fk',
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }).onDelete('cascade'),
  ],
);

/** Global, user-scoped: CLI tokens act as their user. */
export const personalTokens = pgTable(
  'personal_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('personal_tokens_user_id_idx').on(t.userId)],
);

/** Global: OAuth device authorization grant (CLI login) before any user or org is known. */
export const deviceCodes = pgTable('device_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  publicId: text('public_id').notNull().unique(),
  deviceCodeHash: text('device_code_hash').notNull().unique(),
  userCodeHash: text('user_code_hash').notNull().unique(),
  status: text('status').notNull().default('pending'),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  /** What the CLI called itself (`clientName`), the name of the personal token it gets. */
  clientName: text('client_name'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
  createdAt: createdAt(),
});
