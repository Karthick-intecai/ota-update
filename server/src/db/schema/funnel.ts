/**
 * Update funnel (Phase 2.6 spec §4): what device checks and file downloads say about each release.
 * Tenant tables with forced row-level security, like every other; rows are cleaned after 90 days.
 */
import {
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { releases } from './releases';
import { organizations } from './tenancy';

const tz = (name: string) => timestamp(name, { withTimezone: true });

/** One row per release and device: when it was offered, ran it, and fell back from it. */
export const releaseDevices = pgTable(
  'release_devices',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id').notNull(),
    deviceId: text('device_id').notNull(),
    offeredAt: tz('offered_at'),
    runningAt: tz('running_at'),
    failedAt: tz('failed_at'),
  },
  (t) => [
    primaryKey({ name: 'release_devices_pk', columns: [t.releaseId, t.deviceId] }),
    foreignKey({
      name: 'release_devices_release_fk',
      columns: [t.releaseId, t.orgId],
      foreignColumns: [releases.id, releases.orgId],
    }).onDelete('cascade'),
    index('release_devices_device_idx').on(t.orgId, t.deviceId),
  ],
);

/** Launch-file downloads per release and day (a count of requests, not of devices). */
export const releaseDownloads = pgTable(
  'release_downloads',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id').notNull(),
    day: date('day').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'release_downloads_pk', columns: [t.releaseId, t.day] }),
    foreignKey({
      name: 'release_downloads_release_fk',
      columns: [t.releaseId, t.orgId],
      foreignColumns: [releases.id, releases.orgId],
    }).onDelete('cascade'),
  ],
);
