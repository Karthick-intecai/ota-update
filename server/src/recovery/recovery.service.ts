import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { userIdOf } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Db, Tx } from '../db/client';
import { recoveryKeys } from '../db/schema';
import { ApiError } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { DB } from '../tokens';
import { ed25519FromRaw, ed25519Verify } from './ed25519';
import { ChainError, validateRecoveryCertificates } from './x509-chain';

export type Holder = 1 | 2;

export interface HolderInput {
  holder: Holder;
  ed25519PublicKey: string;
  certificate: string;
}

export interface HolderView {
  holder: Holder;
  ed25519PublicKey: string;
  certificate: string;
  lastCheckedAt: Date | null;
  createdAt: Date;
}

export interface RecoverySetView {
  holders: HolderView[];
  /**
   * The set this one replaced (public keys only): apps built before the replacement trust it, so
   * new builds embed both sets until most users have them.
   */
  previousHolders: { holder: Holder; ed25519PublicKey: string }[];
}

const CHALLENGE_MS = 5 * 60_000;

export const noRecoverySet = () =>
  new ApiError(
    'no_recovery_set',
    404,
    'This organization has no recovery keys yet. The owner runs `ota recovery init`.',
  );

const badSet = (message: string) =>
  new ApiError('validation_failed', 422, `Recovery set refused: ${message}`);

const checkFailed = () =>
  new ApiError(
    'recovery_check_failed',
    422,
    'The recovery file did not prove itself: wrong file or passphrase, or the challenge expired. ' +
      'Run the command again.',
  );

/** The bytes a holder signs to prove they still have their file. */
export function checkMessage(org: string, holder: Holder, nonce: string): Buffer {
  return Buffer.from(`ota-recovery-check\n${org}\n${holder}\n${nonce}`, 'utf8');
}

/** The organization's active recovery holders, holder 1 first (empty when there is no set). */
export function activeHolders(tx: Tx, orgId: string) {
  return tx
    .select()
    .from(recoveryKeys)
    .where(and(eq(recoveryKeys.orgId, orgId), eq(recoveryKeys.status, 'active')))
    .orderBy(asc(recoveryKeys.holder));
}

/** The holders of the most recently replaced set (both retired by one update, so one retiredAt). */
async function previousHolders(tx: Tx, orgId: string): Promise<RecoverySetView['previousHolders']> {
  const [last] = await tx
    .select({ retiredAt: recoveryKeys.retiredAt })
    .from(recoveryKeys)
    .where(and(eq(recoveryKeys.orgId, orgId), eq(recoveryKeys.status, 'retired')))
    .orderBy(desc(recoveryKeys.retiredAt))
    .limit(1);
  if (!last?.retiredAt) return [];
  const rows = await tx
    .select({ holder: recoveryKeys.holder, ed25519PublicKey: recoveryKeys.ed25519PublicKey })
    .from(recoveryKeys)
    .where(
      and(
        eq(recoveryKeys.orgId, orgId),
        eq(recoveryKeys.status, 'retired'),
        eq(recoveryKeys.retiredAt, last.retiredAt),
      ),
    )
    .orderBy(asc(recoveryKeys.holder));
  return rows.map((r) => ({ holder: r.holder as Holder, ed25519PublicKey: r.ed25519PublicKey }));
}

/**
 * The organization's offline recovery set (recovery keys). Only public halves reach the server;
 * holders prove they still have their files by signing a single-use challenge.
 */
@Injectable()
export class RecoveryService {
  constructor(@Inject(DB) private readonly db: Db) {}

  get(ctx: RequestContext): Promise<RecoverySetView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const rows = await activeHolders(tx, ctx.org!.id);
      if (rows.length === 0) throw noRecoverySet();
      return { holders: rows.map(view), previousHolders: await previousHolders(tx, ctx.org!.id) };
    });
  }

  /** Registers the set; an active set is 409 `recovery_exists` unless `replace` retires it. */
  register(
    ctx: RequestContext,
    holders: HolderInput[],
    replace: boolean,
  ): Promise<RecoverySetView> {
    const [one, two] = validateSet(holders);
    return tenantTx(this.db, ctx, async (tx) => {
      const orgId = ctx.org!.id;
      const existing = await activeHolders(tx, orgId);
      if (existing.length > 0) {
        if (!replace) {
          throw new ApiError(
            'recovery_exists',
            409,
            'This organization already has recovery keys. Replacing them needs --replace, and ' +
              'phones keep trusting the old set until their next store build.',
          );
        }
        await tx
          .update(recoveryKeys)
          .set({ status: 'retired', retiredAt: new Date(), challengeNonce: null })
          .where(and(eq(recoveryKeys.orgId, orgId), eq(recoveryKeys.status, 'active')));
      }
      const createdBy = userIdOf(ctx.principal);
      const rows = await tx
        .insert(recoveryKeys)
        .values(
          [one, two].map((h) => ({
            orgId,
            holder: h.holder,
            ed25519PublicKey: h.ed25519PublicKey,
            certificatePem: h.certificate,
            createdBy,
          })),
        )
        .returning();
      await audit(
        tx,
        ctx,
        replace && existing.length ? 'recovery.replaced' : 'recovery.registered',
        {
          type: 'organization',
          id: ctx.org!.slug,
        },
      );
      return {
        holders: rows.sort((a, b) => a.holder - b.holder).map(view),
        previousHolders: await previousHolders(tx, orgId),
      };
    });
  }

  /** A single-use nonce for holder `holder`, valid 5 minutes. */
  challenge(ctx: RequestContext, holder: Holder): Promise<{ nonce: string; expiresAt: Date }> {
    return tenantTx(this.db, ctx, async (tx) => {
      const row = await holderRow(tx, ctx.org!.id, holder);
      const nonce = randomBytes(24).toString('base64url');
      const expiresAt = new Date(Date.now() + CHALLENGE_MS);
      await tx
        .update(recoveryKeys)
        .set({ challengeNonce: nonce, challengeExpiresAt: expiresAt })
        .where(eq(recoveryKeys.id, row.id));
      return { nonce, expiresAt };
    });
  }

  /** Checks the holder's signature over the open challenge and records the date. */
  async check(
    ctx: RequestContext,
    input: { holder: Holder; nonce: string; signature: string },
  ): Promise<HolderView> {
    const outcome = await tenantTx(this.db, ctx, async (tx) => {
      const row = await holderRow(tx, ctx.org!.id, input.holder);
      const open =
        row.challengeNonce !== null &&
        row.challengeNonce === input.nonce &&
        row.challengeExpiresAt !== null &&
        row.challengeExpiresAt.getTime() > Date.now();
      // The nonce is spent whether or not the signature verifies.
      await tx
        .update(recoveryKeys)
        .set({ challengeNonce: null, challengeExpiresAt: null })
        .where(eq(recoveryKeys.id, row.id));
      const message = checkMessage(ctx.org!.slug, input.holder, input.nonce);
      if (!open || !ed25519Verify(ed25519FromRaw(row.ed25519PublicKey), message, input.signature)) {
        return { failed: true as const };
      }
      const [updated] = await tx
        .update(recoveryKeys)
        .set({ lastCheckedAt: new Date() })
        .where(eq(recoveryKeys.id, row.id))
        .returning();
      await audit(
        tx,
        ctx,
        'recovery.checked',
        { type: 'organization', id: ctx.org!.slug },
        {
          holder: { to: input.holder },
        },
      );
      return { view: view(updated!) };
    });
    if ('failed' in outcome) throw checkFailed();
    return outcome.view;
  }
}

async function holderRow(tx: Tx, orgId: string, holder: Holder) {
  const rows = await activeHolders(tx, orgId);
  if (rows.length === 0) throw noRecoverySet();
  const row = rows.find((r) => r.holder === holder);
  if (!row) throw noRecoverySet();
  return row;
}

function view(r: typeof recoveryKeys.$inferSelect): HolderView {
  return {
    holder: r.holder as Holder,
    ed25519PublicKey: r.ed25519PublicKey,
    certificate: r.certificatePem,
    lastCheckedAt: r.lastCheckedAt,
    createdAt: r.createdAt,
  };
}

function validateSet(holders: HolderInput[]): [HolderInput, HolderInput] {
  const one = holders.find((h) => h.holder === 1);
  const two = holders.find((h) => h.holder === 2);
  if (holders.length !== 2 || !one || !two) throw badSet('give exactly holders 1 and 2.');
  for (const h of [one, two]) {
    try {
      ed25519FromRaw(h.ed25519PublicKey);
    } catch {
      throw badSet(`holder ${h.holder}'s Ed25519 key must be 32 bytes, base64.`);
    }
  }
  if (one.ed25519PublicKey === two.ed25519PublicKey) {
    throw badSet('each holder needs their own Ed25519 key.');
  }
  try {
    validateRecoveryCertificates(one.certificate, two.certificate);
  } catch (err) {
    if (err instanceof ChainError) throw badSet(err.message);
    throw err;
  }
  return [one, two];
}
