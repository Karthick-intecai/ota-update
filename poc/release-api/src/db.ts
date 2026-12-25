import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkArtifactSet, type Platform, type ReleaseRequest } from '@ota/poc-adapter-api';
import pg from 'pg';

export interface Artifact {
  role: 'launch' | 'asset';
  path: string;
  sha256: string;
  size: number;
  contentType: string;
}

export interface Release {
  id: string;
  appId: string;
  platform: Platform;
  runtimeId: string;
  adapterId: string;
  createdAt: Date;
  metadata: Record<string, unknown>;
  artifacts: Artifact[];
}

export type Deployment =
  | { kind: 'none' }
  | { kind: 'release'; release: Release }
  | { kind: 'rolledBack'; at: Date };

export class InvalidRelease extends Error {}

const CHANNEL = 'production';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEMA_LOCK = 4_300_004;

export class Db {
  private readonly pool: pg.Pool;

  private constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  /** Connects and creates the tables if needed (serialised across processes by an advisory lock). */
  static async connect(url: string): Promise<Db> {
    const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 3000 });
    const ddl = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
    const c = await pool.connect().catch(async (err: unknown) => {
      await pool.end();
      throw err;
    });
    try {
      await c.query('SELECT pg_advisory_lock($1)', [SCHEMA_LOCK]);
      await c.query(ddl);
    } finally {
      await c.query('SELECT pg_advisory_unlock($1)', [SCHEMA_LOCK]).catch(() => {});
      c.release();
    }
    return new Db(pool);
  }

  async ensureApp(appId: string): Promise<void> {
    await this.pool.query('INSERT INTO apps (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING', [appId]);
  }

  /** Inserts the release and its artifacts and points the deployment at it, clearing any rollback. */
  async publish(appId: string, req: ReleaseRequest): Promise<Release> {
    const errs = checkArtifactSet(req);
    if (typeof req.adapterId !== 'string' || req.adapterId.length === 0) errs.push('adapterId is required');
    if (req.metadata === null || typeof req.metadata !== 'object' || Array.isArray(req.metadata)) {
      errs.push('metadata must be an object');
    }
    if (errs.length) throw new InvalidRelease(errs.join('; '));
    const id = randomUUID();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('INSERT INTO apps (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING', [appId]);
      await c.query(
        `INSERT INTO releases (id, app_id, platform, runtime_id, adapter_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, appId, req.platform, req.runtimeId, req.adapterId, JSON.stringify(req.metadata)],
      );
      for (const [i, f] of req.files.entries()) {
        await c.query(
          `INSERT INTO artifacts (release_id, ord, role, path, sha256, size, content_type)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, i, f.role, f.path, f.sha256, f.size, f.contentType],
        );
      }
      await c.query(
        `INSERT INTO deployments (app_id, channel, platform, runtime_id, release_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (app_id, channel, platform, runtime_id)
         DO UPDATE SET release_id = EXCLUDED.release_id, rolled_back_to_embedded_at = NULL, updated_at = now()`,
        [appId, CHANNEL, req.platform, req.runtimeId, id],
      );
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
    const rel = await this.release(appId, id);
    if (!rel) throw new Error(`release ${id} vanished after insert`);
    return rel;
  }

  /** Marks the deployment as rolled back to the embedded bundle and returns when. */
  async rollback(appId: string, platform: Platform, runtimeId: string): Promise<Date> {
    await this.ensureApp(appId);
    const r = await this.pool.query<{ at: Date }>(
      `INSERT INTO deployments (app_id, channel, platform, runtime_id, rolled_back_to_embedded_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (app_id, channel, platform, runtime_id)
       DO UPDATE SET rolled_back_to_embedded_at = now(), updated_at = now()
       RETURNING rolled_back_to_embedded_at AS at`,
      [appId, CHANNEL, platform, runtimeId],
    );
    return r.rows[0]!.at;
  }

  async deployment(appId: string, platform: Platform, runtimeId: string): Promise<Deployment> {
    const r = await this.pool.query<{ release_id: string | null; at: Date | null }>(
      `SELECT release_id, rolled_back_to_embedded_at AS at FROM deployments
       WHERE app_id = $1 AND channel = $2 AND platform = $3 AND runtime_id = $4`,
      [appId, CHANNEL, platform, runtimeId],
    );
    const row = r.rows[0];
    if (!row) return { kind: 'none' };
    if (row.at) return { kind: 'rolledBack', at: row.at };
    if (!row.release_id) return { kind: 'none' };
    const release = await this.release(appId, row.release_id);
    return release ? { kind: 'release', release } : { kind: 'none' };
  }

  async release(appId: string, releaseId: string): Promise<Release | null> {
    if (!UUID.test(releaseId)) return null;
    const r = await this.pool.query(
      `SELECT id, app_id, platform, runtime_id, adapter_id, created_at, metadata
       FROM releases WHERE app_id = $1 AND id = $2`,
      [appId, releaseId],
    );
    const row = r.rows[0];
    if (!row) return null;
    const a = await this.pool.query(
      `SELECT role, path, sha256, size, content_type FROM artifacts WHERE release_id = $1 ORDER BY ord`,
      [releaseId],
    );
    return {
      id: row.id,
      appId: row.app_id,
      platform: row.platform,
      runtimeId: row.runtime_id,
      adapterId: row.adapter_id,
      createdAt: row.created_at,
      metadata: row.metadata,
      artifacts: a.rows.map((x) => ({
        role: x.role,
        path: x.path,
        sha256: x.sha256,
        size: Number(x.size),
        contentType: x.content_type,
      })),
    };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
