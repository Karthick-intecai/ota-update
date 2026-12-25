import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { userIdOf } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Db } from '../db/client';
import { appKeys } from '../db/schema';
import { ApiError, conflict, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { newPublicId } from '../ids';
import { resolveApp } from '../projects/catalog.service';
import { DB } from '../tokens';
import { parsePublicKey, type KeyAlgorithm } from './parse-public-key';

export type KeyStatus = 'active' | 'retired';

export interface KeyView {
  id: string;
  algorithm: KeyAlgorithm;
  keyId: string;
  status: KeyStatus;
}

export interface KeyDetails extends KeyView {
  publicKey: string;
  createdAt: Date;
  retiredAt: Date | null;
}

/** Where a key route points: `…/projects/:project/apps/:app`. */
export interface AppPath {
  project: string;
  app: string;
}

const viewColumns = {
  id: appKeys.publicId,
  algorithm: appKeys.algorithm,
  keyId: appKeys.keyId,
  status: appKeys.status,
};

/**
 * An app's public signing keys (spec 5.6). Only public halves are stored; a private key is
 * refused, and the refusal is audited without any key material.
 */
@Injectable()
export class KeysService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The app's keys, oldest first, retired ones included. */
  list(ctx: RequestContext, path: AppPath): Promise<KeyDetails[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const rows = await tx
        .select({
          ...viewColumns,
          publicKey: appKeys.publicKeyPem,
          createdAt: appKeys.createdAt,
          retiredAt: appKeys.retiredAt,
        })
        .from(appKeys)
        .where(eq(appKeys.appId, app.internalId))
        .orderBy(asc(appKeys.createdAt), asc(appKeys.keyId));
      return rows.map((r) => ({ ...r, ...toView(r) }));
    });
  }

  /**
   * Registers a public key. A `keyId` taken in the app (by an active or a retired key) is 409. A
   * private key is 422 `private_key_rejected`; its audit row commits even though the request fails.
   */
  async register(
    ctx: RequestContext,
    path: AppPath,
    input: { algorithm: KeyAlgorithm; keyId: string; publicKey: string },
  ): Promise<KeyView> {
    const outcome = await tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const changes = { algorithm: { to: input.algorithm }, keyId: { to: input.keyId } };
      let pem: string;
      try {
        ({ pem } = parsePublicKey(input.publicKey, input.algorithm));
      } catch (err) {
        if (err instanceof ApiError && err.code === 'private_key_rejected') {
          await audit(tx, ctx, 'key.private_key_rejected', { type: 'app', id: app.id }, changes);
          return { rejected: err };
        }
        throw err;
      }
      const [row] = await tx
        .insert(appKeys)
        .values({
          publicId: newPublicId('key'),
          orgId: ctx.org!.id,
          appId: app.internalId,
          algorithm: input.algorithm,
          keyId: input.keyId,
          publicKeyPem: pem,
          createdBy: userIdOf(ctx.principal),
        })
        .onConflictDoNothing()
        .returning(viewColumns);
      if (!row) throw conflict('This app already has a key with this keyId.');
      await audit(tx, ctx, 'key.registered', { type: 'key', id: row.id }, changes);
      return { view: toView(row) };
    });
    if ('rejected' in outcome) throw outcome.rejected;
    return outcome.view;
  }

  /** Retires an active key; it stays listed for history. Retiring a retired key is 409. */
  retire(ctx: RequestContext, path: AppPath, id: string): Promise<KeyView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const [row] = await tx
        .select(viewColumns)
        .from(appKeys)
        .where(and(eq(appKeys.appId, app.internalId), eq(appKeys.publicId, id)))
        .for('update');
      if (!row) throw notFound('No such key.');
      if (row.status === 'retired') throw conflict('This key is already retired.');
      await tx
        .update(appKeys)
        .set({ status: 'retired', retiredAt: sql`now()` })
        .where(eq(appKeys.publicId, id));
      await audit(
        tx,
        ctx,
        'key.retired',
        { type: 'key', id },
        { status: { from: 'active', to: 'retired' } },
      );
      return { ...toView(row), status: 'retired' };
    });
  }
}

/** A `viewColumns` row; the table's checks keep `algorithm` and `status` to the allowed values. */
const toView = (r: { id: string; algorithm: string; keyId: string; status: string }): KeyView => ({
  id: r.id,
  algorithm: r.algorithm as KeyAlgorithm,
  keyId: r.keyId,
  status: r.status as KeyStatus,
});
