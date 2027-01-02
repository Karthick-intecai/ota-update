import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { Config } from '../config';

/** Nest token for the one `EventStore` (Phase 3.1 §12): nothing else talks to ClickHouse. */
export const EVENT_STORE = Symbol('EVENT_STORE');

/** The identity every stored row carries (spec goal 5). */
interface IdentityColumns {
  orgId: string;
  projectId: string;
  appId: string;
  platform: string;
  nativeVersion: string;
  nativeBuild: string;
  runtimeVersion: string;
  updateId: string;
  channel: string;
  installId: string;
  identitySource: string;
  /** ISO time the server received it. */
  receivedAt: string;
}

/** One crash, error, ANR, hang or message event; `payload` is the scrubbed event JSON. */
export interface EventRow extends IdentityColumns {
  eventId: string;
  type: string;
  level: string;
  /** ISO time on the device. */
  timestamp: string;
  exceptionType: string;
  exceptionValue: string;
  mechanism: string;
  handled: boolean;
  message: string;
  payload: string;
}

/** One session update; the highest `seq` of a session wins. */
export interface SessionRow extends IdentityColumns {
  sessionId: string;
  seq: number;
  status: string;
  startedAt: string;
  durationMs: number;
  errors: number;
}

export interface ListEventsQuery {
  appId: string;
  type?: string;
  updateId?: string;
  /** ISO time: only events strictly older than this. */
  before?: string;
  limit: number;
}

export interface EventStore {
  insertEvents(rows: EventRow[]): Promise<void>;
  insertSessions(rows: SessionRow[]): Promise<void>;
  /** Newest first, always inside one org. */
  listEvents(orgId: string, q: ListEventsQuery): Promise<EventRow[]>;
  /** Rejects when ClickHouse doesn't answer within `ms`. */
  ping(ms: number): Promise<void>;
}

const IDENTITY_SQL = `org_id, project_id, app_id, platform, native_version, native_build,
  runtime_version, update_id, channel, install_id, identity_source, received_at`;

/** Writes wait for ClickHouse's ack of the async insert, so a 200 means stored (spec goal 12). */
const INSERT_SETTINGS = {
  async_insert: 1,
  wait_for_async_insert: 1,
  date_time_input_format: 'best_effort',
} as const;

const identityToDb = (r: IdentityColumns) => ({
  org_id: r.orgId,
  project_id: r.projectId,
  app_id: r.appId,
  platform: r.platform,
  native_version: r.nativeVersion,
  native_build: r.nativeBuild,
  runtime_version: r.runtimeVersion,
  update_id: r.updateId,
  channel: r.channel,
  install_id: r.installId,
  identity_source: r.identitySource,
  received_at: r.receivedAt,
});

type DbRow = Record<string, string | number>;

const identityFromDb = (r: DbRow): IdentityColumns => ({
  orgId: String(r.org_id),
  projectId: String(r.project_id),
  appId: String(r.app_id),
  platform: String(r.platform),
  nativeVersion: String(r.native_version),
  nativeBuild: String(r.native_build),
  runtimeVersion: String(r.runtime_version),
  updateId: String(r.update_id),
  channel: String(r.channel),
  installId: String(r.install_id),
  identitySource: String(r.identity_source),
  receivedAt: String(r.received_at),
});

export class ClickHouseEventStore implements EventStore {
  private readonly client: ClickHouseClient;

  constructor(private readonly config: Config['clickhouse']) {
    this.client = createClient({
      url: config.url,
      username: config.user,
      password: config.password,
      database: config.database,
      request_timeout: 10_000,
      clickhouse_settings: { date_time_output_format: 'iso' },
    });
  }

  async insertEvents(rows: EventRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.client.insert({
      table: 'events',
      format: 'JSONEachRow',
      clickhouse_settings: INSERT_SETTINGS,
      values: rows.map((r) => ({
        ...identityToDb(r),
        event_id: r.eventId,
        type: r.type,
        level: r.level,
        timestamp: r.timestamp,
        exception_type: r.exceptionType,
        exception_value: r.exceptionValue,
        mechanism: r.mechanism,
        handled: r.handled ? 1 : 0,
        message: r.message,
        payload: r.payload,
      })),
    });
  }

  async insertSessions(rows: SessionRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.client.insert({
      table: 'sessions',
      format: 'JSONEachRow',
      clickhouse_settings: INSERT_SETTINGS,
      values: rows.map((r) => ({
        ...identityToDb(r),
        session_id: r.sessionId,
        seq: r.seq,
        status: r.status,
        started_at: r.startedAt,
        duration_ms: r.durationMs,
        errors: r.errors,
      })),
    });
  }

  async listEvents(orgId: string, q: ListEventsQuery): Promise<EventRow[]> {
    const where = ['org_id = {orgId:UUID}', 'app_id = {appId:UUID}'];
    if (q.type) where.push('type = {type:String}');
    if (q.updateId) where.push('update_id = {updateId:String}');
    if (q.before) where.push("timestamp < parseDateTime64BestEffort({before:String}, 3, 'UTC')");
    const result = await this.client.query({
      query: `SELECT ${IDENTITY_SQL}, event_id, type, level, timestamp, exception_type,
                exception_value, mechanism, handled, message, payload
              FROM events FINAL
              WHERE ${where.join(' AND ')}
              ORDER BY timestamp DESC, event_id DESC
              LIMIT {limit:UInt32}`,
      query_params: { orgId, ...q },
      format: 'JSONEachRow',
    });
    const rows = await result.json<DbRow>();
    return rows.map((r) => ({
      ...identityFromDb(r),
      eventId: String(r.event_id),
      type: String(r.type),
      level: String(r.level),
      timestamp: String(r.timestamp),
      exceptionType: String(r.exception_type),
      exceptionValue: String(r.exception_value),
      mechanism: String(r.mechanism),
      handled: Number(r.handled) === 1,
      message: String(r.message),
      payload: String(r.payload),
    }));
  }

  async ping(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('ClickHouse ping timed out')), ms);
    });
    try {
      const res = await Promise.race([this.client.ping(), timeout]);
      if (!res.success) throw new Error('ClickHouse ping failed');
    } finally {
      clearTimeout(timer);
    }
  }

  close(): Promise<void> {
    return this.client.close();
  }

  /** Tests only: empties both tables, refusing any database not named `*_test`. */
  async truncateForTests(): Promise<void> {
    if (!this.config.database.endsWith('_test')) throw new Error('not a test database');
    await this.client.command({ query: 'TRUNCATE TABLE events' });
    await this.client.command({ query: 'TRUNCATE TABLE sessions' });
  }

  /** Tests only: every surviving event (newest first) and session row of an org. */
  async listAllForTests(orgId: string): Promise<{ events: EventRow[]; sessions: SessionRow[] }> {
    const apps = await (
      await this.client.query({
        query: 'SELECT DISTINCT app_id FROM events FINAL WHERE org_id = {orgId:UUID}',
        query_params: { orgId },
        format: 'JSONEachRow',
      })
    ).json<{ app_id: string }>();
    const events: EventRow[] = [];
    for (const a of apps)
      events.push(...(await this.listEvents(orgId, { appId: a.app_id, limit: 10_000 })));
    const sessions = await (
      await this.client.query({
        query: 'SELECT session_id FROM sessions FINAL WHERE org_id = {orgId:UUID}',
        query_params: { orgId },
        format: 'JSONEachRow',
      })
    ).json<{ session_id: string }>();
    const out: SessionRow[] = [];
    for (const r of sessions) {
      const row = await this.latestSessionForTests(orgId, r.session_id);
      if (row) out.push(row);
    }
    return { events, sessions: out };
  }

  /** Tests only: a session's surviving row. */
  async latestSessionForTests(orgId: string, sessionId: string): Promise<SessionRow | undefined> {
    const result = await this.client.query({
      query: `SELECT ${IDENTITY_SQL}, session_id, seq, status, started_at, duration_ms, errors
              FROM sessions FINAL WHERE org_id = {orgId:UUID} AND session_id = {sessionId:String}`,
      query_params: { orgId, sessionId },
      format: 'JSONEachRow',
    });
    const [r] = await result.json<DbRow>();
    return r
      ? {
          ...identityFromDb(r),
          sessionId: String(r.session_id),
          seq: Number(r.seq),
          status: String(r.status),
          startedAt: String(r.started_at),
          durationMs: Number(r.duration_ms),
          errors: Number(r.errors),
        }
      : undefined;
  }
}
