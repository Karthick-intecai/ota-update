/**
 * Release pipeline tables (Phase 2.2 spec §6.7). Tenant tables like tenancy.ts: every one has
 * `org_id`, forced row-level security, and composite foreign keys that keep `org_id` equal to the
 * parent's. Signed bytes are stored exactly as the customer's CLI sent them and never rebuilt.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { appKeys, apps, channels } from './tenancy';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const tz = (name: string) => timestamp(name, { withTimezone: true });
const big = (name: string) => bigint(name, { mode: 'number' });

/** A file the server has hashed and copied into `blobs/<sha256>` for this organization. */
export const blobs = pgTable(
  'blobs',
  {
    orgId: uuid('org_id').notNull(),
    sha256: text('sha256').notNull(),
    size: big('size').notNull(),
    verifiedAt: tz('verified_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'blobs_pk', columns: [t.orgId, t.sha256] }),
    check('blobs_sha256_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/** Per-app counter for release sequence numbers and strictly increasing release times. */
export const appSequences = pgTable(
  'app_sequences',
  {
    appId: uuid('app_id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    nextSequence: big('next_sequence').notNull().default(2),
    lastCreatedAt: timestamp('last_created_at', { withTimezone: true, precision: 3 }),
  },
  (t) => [
    foreignKey({
      name: 'app_sequences_app_fk',
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }).onDelete('cascade'),
  ],
);

export const releases = pgTable(
  'releases',
  {
    id: uuid('id').primaryKey(),
    orgId: uuid('org_id').notNull(),
    appId: uuid('app_id').notNull(),
    platform: text('platform').notNull(),
    runtimeVersion: text('runtime_version').notNull(),
    protocol: text('protocol').notNull(),
    status: text('status').notNull().default('draft'),
    /** The description's sequence (`2k`); its rollback command is `sequence + 1`. */
    sequence: big('sequence').notNull(),
    /** The allocated release time, in the signed description; ms precision. */
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    expiresAt: tz('expires_at').notNull(),
    message: text('message'),
    metadata: jsonb('metadata').notNull().default({}),
    keyId: uuid('key_id').references(() => appKeys.id),
    description: bytea('description'),
    descriptionSignature: text('description_signature'),
    rollback: bytea('rollback'),
    rollbackSignature: text('rollback_signature'),
    committedAt: tz('committed_at'),
    createdBy: text('created_by').notNull(),
  },
  (t) => [
    unique('releases_app_id_sequence_unique').on(t.appId, t.sequence),
    unique('releases_id_org_id_unique').on(t.id, t.orgId),
    foreignKey({
      name: 'releases_app_fk',
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }).onDelete('cascade'),
    index('releases_app_platform_runtime_idx').on(
      t.appId,
      t.platform,
      t.runtimeVersion,
      t.sequence,
    ),
    check('releases_platform_check', sql`${t.platform} in ('android', 'ios')`),
    check('releases_protocol_check', sql`${t.protocol} in ('expo-updates-v1', 'native-v1')`),
    check('releases_status_check', sql`${t.status} in ('draft', 'committed', 'expired')`),
    check('releases_sequence_check', sql`${t.sequence} >= 0 and ${t.sequence} % 2 = 0`),
  ],
);

export const releaseFiles = pgTable(
  'release_files',
  {
    orgId: uuid('org_id').notNull(),
    releaseId: uuid('release_id').notNull(),
    ord: integer('ord').notNull(),
    role: text('role').notNull(),
    path: text('path').notNull(),
    sha256: text('sha256').notNull(),
    size: big('size').notNull(),
    contentType: text('content_type').notNull(),
  },
  (t) => [
    primaryKey({ name: 'release_files_pk', columns: [t.releaseId, t.ord] }),
    unique('release_files_release_id_path_unique').on(t.releaseId, t.path),
    foreignKey({
      name: 'release_files_release_fk',
      columns: [t.releaseId, t.orgId],
      foreignColumns: [releases.id, releases.orgId],
    }).onDelete('cascade'),
    check('release_files_role_check', sql`${t.role} in ('launch', 'asset')`),
    // The asset route's download counter finds a launch file by hash (Phase 2.6 §8.5).
    index('release_files_org_sha256_idx').on(t.orgId, t.sha256),
  ],
);

/** What a channel serves for one platform and runtime version. */
export const deployments = pgTable(
  'deployments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    channelId: uuid('channel_id').notNull(),
    platform: text('platform').notNull(),
    runtimeVersion: text('runtime_version').notNull(),
    currentReleaseId: uuid('current_release_id').notNull(),
    previousReleaseId: uuid('previous_release_id'),
    rolloutPercent: integer('rollout_percent').notNull().default(100),
    paused: boolean('paused').notNull().default(false),
    rolledBackAt: tz('rolled_back_at'),
    rollbackSequence: big('rollback_sequence'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('deployments_channel_platform_runtime_unique').on(
      t.channelId,
      t.platform,
      t.runtimeVersion,
    ),
    foreignKey({
      name: 'deployments_channel_fk',
      columns: [t.channelId, t.orgId],
      foreignColumns: [channels.id, channels.orgId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'deployments_current_release_fk',
      columns: [t.currentReleaseId, t.orgId],
      foreignColumns: [releases.id, releases.orgId],
    }),
    foreignKey({
      name: 'deployments_previous_release_fk',
      columns: [t.previousReleaseId, t.orgId],
      foreignColumns: [releases.id, releases.orgId],
    }),
    check('deployments_platform_check', sql`${t.platform} in ('android', 'ios')`),
    check('deployments_rollout_percent_check', sql`${t.rolloutPercent} between 0 and 100`),
  ],
);

/**
 * A deployment waiting for approval (release rules): what the PUT would have set, who asked, and
 * what was decided. At most one pending request per channel, platform and runtime.
 */
export const deploymentRequests = pgTable(
  'deployment_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    channelId: uuid('channel_id').notNull(),
    platform: text('platform').notNull(),
    runtimeVersion: text('runtime_version').notNull(),
    releaseId: uuid('release_id').notNull(),
    rolloutPercent: integer('rollout_percent').notNull(),
    requestedByUserId: text('requested_by_user_id'),
    requestedByCiTokenId: uuid('requested_by_ci_token_id'),
    status: text('status').notNull().default('pending'),
    decidedByUserId: text('decided_by_user_id'),
    decidedAt: tz('decided_at'),
    reason: text('reason'),
    createdAt: tz('created_at').notNull().defaultNow(),
    expiresAt: tz('expires_at').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'deployment_requests_channel_fk',
      columns: [t.channelId, t.orgId],
      foreignColumns: [channels.id, channels.orgId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'deployment_requests_release_fk',
      columns: [t.releaseId, t.orgId],
      foreignColumns: [releases.id, releases.orgId],
    }).onDelete('cascade'),
    uniqueIndex('deployment_requests_one_pending')
      .on(t.channelId, t.platform, t.runtimeVersion)
      .where(sql`${t.status} = 'pending'`),
    index('deployment_requests_org_created_idx').on(t.orgId, t.createdAt),
    check('deployment_requests_platform_check', sql`${t.platform} in ('android', 'ios')`),
    check(
      'deployment_requests_status_check',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'cancelled', 'superseded', 'expired')`,
    ),
    check(
      'deployment_requests_one_requester',
      sql`(${t.requestedByUserId} is null) <> (${t.requestedByCiTokenId} is null)`,
    ),
    check('deployment_requests_rollout_check', sql`${t.rolloutPercent} between 0 and 100`),
  ],
);

export const patchJobs = pgTable(
  'patch_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    appId: uuid('app_id').notNull(),
    fromSha256: text('from_sha256').notNull(),
    toSha256: text('to_sha256').notNull(),
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    runAfter: tz('run_after').notNull().defaultNow(),
    lastError: text('last_error'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('patch_jobs_org_from_to_unique').on(t.orgId, t.fromSha256, t.toSha256),
    foreignKey({
      name: 'patch_jobs_app_fk',
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }).onDelete('cascade'),
    index('patch_jobs_due_idx').on(t.status, t.runAfter),
    check(
      'patch_jobs_status_check',
      sql`${t.status} in ('queued', 'running', 'done', 'failed', 'dropped')`,
    ),
  ],
);

export const patches = pgTable(
  'patches',
  {
    orgId: uuid('org_id').notNull(),
    fromSha256: text('from_sha256').notNull(),
    toSha256: text('to_sha256').notNull(),
    algorithm: text('algorithm').notNull(),
    patchSha256: text('patch_sha256').notNull(),
    size: big('size').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'patches_pk',
      columns: [t.orgId, t.fromSha256, t.toSha256, t.algorithm],
    }),
    check('patches_algorithm_check', sql`${t.algorithm} in ('bsdiff')`),
  ],
);
