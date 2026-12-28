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
import type { Config } from '../config';
import { CONFIG, DB, KEY_SAFE } from '../tokens';
import type { KeySafe } from './key-safe';
import { prepareManagedKey } from './managed-key';
import { parsePublicKey, type KeyAlgorithm } from './parse-public-key';

export type KeyStatus = 'active' | 'retired';

export type KeyCustody = 'managed' | 'customer';

export interface KeyView {
  id: string;
  algorithm: KeyAlgorithm;
  keyId: string;
  status: KeyStatus;
  custody: KeyCustody;
}

export interface KeyDetails extends KeyView {
  publicKey: string;
  /** Expo managed keys: the code-signing certificate to put in the app. */
  certificate: string | null;
  /** Recovery keys: the serial a holder certified this key with (null: not certified). */
  serial: number | null;
  certified: boolean;
  /** Expo: when the key's signing certificate expires. */
  certificateNotAfter: Date | null;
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
  custody: appKeys.custody,
};

/**
 * An app's public signing keys (spec 5.6). Only public halves are stored; a private key is
 * refused, and the refusal is audited without any key material.
 */
@Injectable()
export class KeysService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KEY_SAFE) private readonly safe: KeySafe,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** The app's keys, oldest first, retired ones included. */
  list(ctx: RequestContext, path: AppPath): Promise<KeyDetails[]> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const rows = await tx
        .select({
          ...viewColumns,
          publicKey: appKeys.publicKeyPem,
          certificate: appKeys.certificatePem,
          serial: appKeys.serial,
          certificateNotAfter: appKeys.certificateNotAfter,
          createdAt: appKeys.createdAt,
          retiredAt: appKeys.retiredAt,
        })
        .from(appKeys)
        .where(eq(appKeys.appId, app.internalId))
        .orderBy(asc(appKeys.createdAt), asc(appKeys.keyId));
      return rows.map((r) => ({ ...r, ...toView(r), certified: r.serial !== null }));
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

  /**
   * Makes managed key `keyId` in the key safe and records its public half (managed signing). A
   * `keyId` taken in the app is 409, checked before the key safe is asked.
   */
  async createManaged(ctx: RequestContext, path: AppPath, keyId: string): Promise<KeyView> {
    if (!this.config.keySafe) {
      throw new ApiError(
        'managed_signing_unavailable',
        422,
        'This server has no key safe, so it can’t hold signing keys. Use a key you hold: ' +
          '`ota keys rotate --key-id <id> --own-key`.',
      );
    }
    const app = await tenantTx(this.db, ctx, async (tx) => {
      const found = await resolveApp(tx, ctx, path.project, path.app);
      const [taken] = await tx
        .select({ id: appKeys.id })
        .from(appKeys)
        .where(and(eq(appKeys.appId, found.internalId), eq(appKeys.keyId, keyId)));
      if (taken) throw conflict('This app already has a key with this keyId.');
      return found;
    });
    const key = await prepareManagedKey(
      this.safe,
      { id: app.internalId, slug: app.slug, framework: app.framework },
      keyId,
    );
    return tenantTx(this.db, ctx, async (tx) => {
      const [row] = await tx
        .insert(appKeys)
        .values({
          publicId: newPublicId('key'),
          orgId: ctx.org!.id,
          appId: app.internalId,
          algorithm: key.algorithm,
          keyId,
          publicKeyPem: key.publicKeyPem,
          certificatePem: key.certificatePem,
          custody: 'managed',
          createdBy: userIdOf(ctx.principal),
        })
        .onConflictDoNothing()
        .returning(viewColumns);
      if (!row) throw conflict('This app already has a key with this keyId.');
      await audit(
        tx,
        ctx,
        'key.created',
        { type: 'key', id: row.id },
        {
          algorithm: { to: key.algorithm },
          keyId: { to: keyId },
          custody: { to: 'managed' },
        },
      );
      return toView(row);
    });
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
      return { ...toView(row), status: 'retired' as const };
    });
  }
}

/** A `viewColumns` row; the table's checks keep `algorithm` and `status` to the allowed values. */
const toView = (r: {
  id: string;
  algorithm: string;
  keyId: string;
  status: string;
  custody: string;
}): KeyView => ({
  id: r.id,
  algorithm: r.algorithm as KeyAlgorithm,
  keyId: r.keyId,
  status: r.status as KeyStatus,
  custody: r.custody as KeyCustody,
});
