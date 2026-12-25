/**
 * Logs and sign-in bookkeeping. `audit_events` and `security_events` are append-only for the
 * server: `ota_app` has INSERT and SELECT on them, never UPDATE or DELETE.
 */
import { index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { organizations } from './tenancy';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** Tenant table, under row-level security. Written in the same transaction as the change. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id),
    /**
     * `{ type: 'user', userId, sessionId? }`, `{ type: 'personal_token', userId, tokenId, prefix }`
     * or `{ type: 'ci_token', tokenId, prefix }` (src/audit/audit.ts).
     */
    actor: jsonb('actor').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    /** Before/after of the changed fields only; never secrets. */
    changes: jsonb('changes'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_events_org_id_created_at_idx').on(t.orgId, t.createdAt.desc(), t.id.desc())],
);

/** Global, per user: sign-in, failed sign-in, two-factor and password events. */
export const securityEvents = pgTable(
  'security_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    details: jsonb('details'),
    createdAt: createdAt(),
  },
  (t) => [index('security_events_user_id_created_at_idx').on(t.userId, t.createdAt.desc())],
);

/** Global: sign-in rate limit per IP and per email (keys such as `ip:…`, `email:…`). */
export const rateLimitHits = pgTable('rate_limit_hits', {
  key: text('key').primaryKey(),
  failures: integer('failures').notNull().default(0),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lockouts: integer('lockouts').notNull().default(0),
  /** Attempts let through and not yet answered (reserved before the password is checked). */
  inFlight: integer('in_flight').notNull().default(0),
  /** When the newest reservation was made; reservations older than a minute stop counting. */
  reservedAt: timestamp('reserved_at', { withTimezone: true }),
});
