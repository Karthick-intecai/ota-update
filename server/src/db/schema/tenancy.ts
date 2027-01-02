/**
 * Tenant tables. Every one carries `org_id` and is under forced row-level security
 * (drizzle/*_rls_and_grants.sql): rows are visible only inside `withTenant(db, orgId, …)`.
 * Child tables repeat `org_id` on purpose; a composite foreign key to the parent's `(id, org_id)`
 * keeps the copy equal to the parent's, so a row can never point into another organization.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { user } from './auth';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  publicId: text('public_id').notNull().unique(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  createdAt: createdAt(),
  /** "Require 2FA for all members": members without two-factor get `two_factor_required`. */
  requireTwoFactor: boolean('require_two_factor').notNull().default(false),
  /** Equal to `id`, so the tenant policy is the same expression on every tenant table. */
  orgId: uuid('org_id')
    .notNull()
    .generatedAlwaysAs(sql`id`),
});

export const memberships = pgTable(
  'memberships',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    index('memberships_user_id_idx').on(t.userId),
    check('memberships_role_check', sql`${t.role} in ('owner', 'admin', 'developer', 'viewer')`),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => user.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('invitations_org_id_email_idx').on(t.orgId, t.email),
    // The owner role can't be given by invitation (spec 5.4).
    check('invitations_role_check', sql`${t.role} in ('admin', 'developer', 'viewer')`),
  ],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('projects_org_id_slug_unique').on(t.orgId, t.slug),
    unique('projects_id_org_id_unique').on(t.id, t.orgId),
  ],
);

export const apps = pgTable(
  'apps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    framework: text('framework').notNull(),
    platforms: text('platforms').array().notNull(),
    /** Public, write-only key crash and error reports authenticate with (Phase 3.1 §9). */
    ingestKey: text('ingest_key').notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('apps_project_id_slug_unique').on(t.projectId, t.slug),
    unique('apps_id_org_id_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'apps_project_fk',
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }).onDelete('cascade'),
    check('apps_framework_check', sql`${t.framework} in ('expo', 'react-native')`),
    check(
      'apps_platforms_check',
      sql`cardinality(${t.platforms}) >= 1 and ${t.platforms} <@ array['android', 'ios']::text[]`,
    ),
  ],
);

export const environments = pgTable(
  'environments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id').notNull(),
    appId: uuid('app_id').notNull(),
    name: text('name').notNull(),
    /** Who can release here: admins and owner, plus picked developers, or every developer. */
    releaseAccess: text('release_access').notNull().default('developers'),
    /** Developer and CI deployments wait for an admin's or the owner's approval. */
    requireApproval: boolean('require_approval').notNull().default(false),
  },
  (t) => [
    unique('environments_app_id_name_unique').on(t.appId, t.name),
    check(
      'environments_release_access_check',
      sql`${t.releaseAccess} in ('admins', 'selected', 'developers')`,
    ),
    unique('environments_id_org_id_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'environments_app_fk',
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }).onDelete('cascade'),
    check('environments_name_check', sql`${t.name} in ('development', 'staging', 'production')`),
  ],
);

/** Developers picked to release to an environment whose access is `selected`. */
export const environmentReleasers = pgTable(
  'environment_releasers',
  {
    orgId: uuid('org_id').notNull(),
    environmentId: uuid('environment_id').notNull(),
    userId: text('user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.environmentId, t.userId] }),
    foreignKey({
      name: 'environment_releasers_environment_fk',
      columns: [t.environmentId, t.orgId],
      foreignColumns: [environments.id, environments.orgId],
    }).onDelete('cascade'),
    // Leaving the organization removes the pick.
    foreignKey({
      name: 'environment_releasers_membership_fk',
      columns: [t.orgId, t.userId],
      foreignColumns: [memberships.orgId, memberships.userId],
    }).onDelete('cascade'),
  ],
);

export const channels = pgTable(
  'channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id').notNull(),
    environmentId: uuid('environment_id').notNull(),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('channels_environment_id_name_unique').on(t.environmentId, t.name),
    unique('channels_id_org_id_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'channels_environment_fk',
      columns: [t.environmentId, t.orgId],
      foreignColumns: [environments.id, environments.orgId],
    }).onDelete('cascade'),
  ],
);

export const appKeys = pgTable(
  'app_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publicId: text('public_id').notNull().unique(),
    orgId: uuid('org_id').notNull(),
    appId: uuid('app_id').notNull(),
    algorithm: text('algorithm').notNull(),
    keyId: text('key_id').notNull(),
    publicKeyPem: text('public_key_pem').notNull(),
    /** `managed`: held by the key safe, which signs; `customer`: the customer holds the private key. */
    custody: text('custody').notNull().default('customer'),
    /** Expo managed keys: the self-signed code-signing certificate (public). */
    certificatePem: text('certificate_pem'),
    status: text('status').notNull().default('active'),
    /** Recovery keys: the serial a holder certified this managed key with (null: not certified). */
    serial: integer('serial'),
    /** React Native: the exact signed `otaKeyCertificate` JSON, and its Ed25519 signature. */
    keyCertificate: text('key_certificate'),
    keyCertificateSignature: text('key_certificate_signature'),
    /** Expo: the chain served with each manifest (leaf PEM, then holder 2's when it signed). */
    certificateChainPem: text('certificate_chain_pem'),
    certificateNotAfter: timestamp('certificate_not_after', { withTimezone: true }),
    certifiedByHolder: integer('certified_by_holder'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
  },
  (t) => [
    unique('app_keys_app_id_key_id_unique').on(t.appId, t.keyId),
    check('app_keys_serial_check', sql`${t.serial} is null or ${t.serial} >= 1`),
    foreignKey({
      name: 'app_keys_app_fk',
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }).onDelete('cascade'),
    check('app_keys_algorithm_check', sql`${t.algorithm} in ('ed25519', 'rsa-v1_5-sha256')`),
    check('app_keys_status_check', sql`${t.status} in ('active', 'retired')`),
    check('app_keys_custody_check', sql`${t.custody} in ('managed', 'customer')`),
  ],
);

/**
 * An organization's offline recovery set (recovery keys): one row per holder. Only public halves
 * are stored; the private keys stay in the holders' encrypted files.
 */
export const recoveryKeys = pgTable(
  'recovery_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    holder: integer('holder').notNull(),
    /** React Native: raw Ed25519 public key, base64. */
    ed25519PublicKey: text('ed25519_public_key').notNull(),
    /** Expo: holder 1 the self-signed root certificate, holder 2 an intermediate issued by it. */
    certificatePem: text('certificate_pem').notNull(),
    status: text('status').notNull().default('active'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    /** The open possession check: single use, 5 minutes. */
    challengeNonce: text('challenge_nonce'),
    challengeExpiresAt: timestamp('challenge_expires_at', { withTimezone: true }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('recovery_keys_one_active_holder')
      .on(t.orgId, t.holder)
      .where(sql`${t.status} = 'active'`),
    check('recovery_keys_holder_check', sql`${t.holder} in (1, 2)`),
    check('recovery_keys_status_check', sql`${t.status} in ('active', 'retired')`),
  ],
);
