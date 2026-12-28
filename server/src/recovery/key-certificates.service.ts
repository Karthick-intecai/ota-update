import { createPublicKey } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, max, ne, sql } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { tenantTx } from '../authz/tenant';
import type { Db, Tx } from '../db/client';
import { appKeys, recoveryKeys, releases } from '../db/schema';
import { ApiError, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { KeySafeError, transitKeyName, type KeySafe } from '../keys/key-safe';
import type { AppPath } from '../keys/keys.service';
import { safeKeyType } from '../keys/managed-key';
import { resolveApp } from '../projects/catalog.service';
import { checkerFor } from '../releases/protocols';
import { DB, KEY_SAFE } from '../tokens';
import { ed25519FromRaw, ed25519Verify, rawEd25519 } from './ed25519';
import { activeHolders, noRecoverySet, type Holder } from './recovery.service';
import { ChainError, certificatePublicKeyPem, validateChain } from './x509-chain';

/** The body of `POST …/keys/:id/certificate`. */
export type CertificateInput =
  { payload: string; signature: string } | { chain: string[]; serial: number };

export interface CertifiedKey {
  id: string;
  keyId: string;
  serial: number;
  certifiedByHolder: Holder;
  certificateNotAfter: Date | null;
  /** Releases moved to this key (a higher serial: emergency rotation). */
  resigned: number;
}

const MAX_LEAF_DAYS = 366;
const DAY_MS = 86_400_000;
const BATCH = 50;

const bad = (message: string) =>
  new ApiError('bad_key_certificate', 422, `Key certificate refused: ${message}`);

const serialConflict = (expected: number) =>
  new ApiError(
    'serial_conflict',
    409,
    `Key certificate refused: the serial must be ${expected}. Someone may have certified ` +
      'another key meanwhile; run `ota recovery status`.',
  );

interface Checked {
  serial: number;
  holder: Holder;
  keyCertificate: string | null;
  keyCertificateSignature: string | null;
  certificateChainPem: string | null;
  certificateNotAfter: Date | null;
}

/**
 * Key certificates (recovery keys): a recovery holder vouches for a managed signing key. A higher
 * serial than any before is an emergency rotation: every committed release of the app moves to
 * the new key, and the app's other managed keys retire.
 */
@Injectable()
export class KeyCertificatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KEY_SAFE) private readonly safe: KeySafe,
  ) {}

  async certify(
    ctx: RequestContext,
    path: AppPath,
    keyPublicId: string,
    input: CertificateInput,
  ): Promise<CertifiedKey> {
    const recorded = await tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const [key] = await tx
        .select()
        .from(appKeys)
        .where(and(eq(appKeys.appId, app.internalId), eq(appKeys.publicId, keyPublicId)))
        .for('update');
      if (!key) throw notFound('No such key.');
      if (key.custody !== 'managed') {
        throw bad('only keys held by OTA’s key safe can be certified; a key you hold is yours.');
      }
      if (key.status !== 'active') throw bad('this key is retired.');
      const holders = await activeHolders(tx, ctx.org!.id);
      if (holders.length === 0) throw noRecoverySet();

      const checked =
        'chain' in input
          ? checkExpo(input, key.publicKeyPem, holders)
          : checkReactNative(
              input,
              { appId: app.id, keyId: key.keyId, pem: key.publicKeyPem },
              holders,
            );
      if (app.framework === 'expo' && !('chain' in input)) {
        throw bad('an Expo app needs a certificate chain.');
      }
      if (app.framework === 'react-native' && 'chain' in input) {
        throw bad('a React Native app needs an otaKeyCertificate.');
      }

      const [{ highest } = { highest: null }] = await tx
        .select({ highest: max(appKeys.serial) })
        .from(appKeys)
        .where(eq(appKeys.appId, app.internalId));
      if (key.serial !== null) {
        if (checked.serial !== key.serial) throw serialConflict(key.serial);
      } else if (checked.serial !== (highest ?? 0) + 1) {
        throw serialConflict((highest ?? 0) + 1);
      }
      const isNewest = checked.serial >= (highest ?? 0);

      await tx
        .update(appKeys)
        .set({
          serial: checked.serial,
          keyCertificate: checked.keyCertificate,
          keyCertificateSignature: checked.keyCertificateSignature,
          certificateChainPem: checked.certificateChainPem,
          certificateNotAfter: checked.certificateNotAfter,
          certifiedByHolder: checked.holder,
        })
        .where(eq(appKeys.id, key.id));
      await tx
        .update(recoveryKeys)
        .set({ lastCheckedAt: sql`now()` })
        .where(
          and(
            eq(recoveryKeys.orgId, ctx.org!.id),
            eq(recoveryKeys.status, 'active'),
            eq(recoveryKeys.holder, checked.holder),
          ),
        );
      // A rotation: the older managed keys retire first, so no new release can be committed on
      // them while the releases move.
      const rotating = isNewest && checked.serial > 1;
      if (rotating) {
        await tx
          .update(appKeys)
          .set({ status: 'retired', retiredAt: sql`now()` })
          .where(
            and(
              eq(appKeys.appId, app.internalId),
              eq(appKeys.custody, 'managed'),
              eq(appKeys.status, 'active'),
              ne(appKeys.id, key.id),
            ),
          );
      }
      await audit(
        tx,
        ctx,
        'key.certified',
        { type: 'key', id: key.publicId },
        { serial: { to: checked.serial }, holder: { to: checked.holder } },
      );
      return {
        rotating,
        appInternalId: app.internalId,
        framework: app.framework,
        key: { id: key.id, keyId: key.keyId, publicKeyPem: key.publicKeyPem },
        checked,
        publicId: key.publicId,
      };
    });

    const resigned = recorded.rotating
      ? await this.moveReleases(ctx, recorded.appInternalId, recorded.framework, recorded.key)
      : 0;
    return {
      id: recorded.publicId,
      keyId: recorded.key.keyId,
      serial: recorded.checked.serial,
      certifiedByHolder: recorded.checked.holder,
      certificateNotAfter: recorded.checked.certificateNotAfter,
      resigned,
    };
  }

  /**
   * Re-signs every committed release of the app not yet on `key`, in batches, until none is left.
   * Signing happens outside transactions; each batch is recorded in one. A key safe failure
   * stops with 503; sending the same certificate again resumes.
   */
  private async moveReleases(
    ctx: RequestContext,
    appInternalId: string,
    framework: 'expo' | 'react-native',
    key: { id: string; keyId: string; publicKeyPem: string },
  ): Promise<number> {
    const name = transitKeyName(appInternalId, key.keyId);
    const type = safeKeyType(framework);
    const checker = checkerFor(framework);
    let moved = 0;
    for (;;) {
      const batch = await tenantTx(this.db, ctx, (tx) =>
        pendingReleases(tx, appInternalId, key.id),
      );
      if (batch.length === 0) return moved;
      const signed: { id: string; description: string; rollback: string }[] = [];
      try {
        for (const r of batch) {
          const description = await this.safe.sign(name, r.description!, type);
          const rollback = await this.safe.sign(name, r.rollback!, type);
          if (
            !checker.verify(key.publicKeyPem, r.description!, description) ||
            !checker.verify(key.publicKeyPem, r.rollback!, rollback)
          ) {
            throw new KeySafeError(
              `${name}: signature does not verify with the recorded public key`,
            );
          }
          signed.push({ id: r.id, description, rollback });
        }
      } finally {
        // What was signed before a failure is kept, so sending the certificate again resumes.
        await this.record(ctx, key.id, signed);
      }
      moved += signed.length;
    }
  }

  private record(
    ctx: RequestContext,
    keyRowId: string,
    signed: { id: string; description: string; rollback: string }[],
  ): Promise<void> {
    if (signed.length === 0) return Promise.resolve();
    return tenantTx(this.db, ctx, async (tx) => {
      for (const s of signed) {
        await tx
          .update(releases)
          .set({
            keyId: keyRowId,
            descriptionSignature: s.description,
            rollbackSignature: s.rollback,
          })
          .where(eq(releases.id, s.id));
      }
    });
  }
}

function pendingReleases(tx: Tx, appInternalId: string, keyId: string) {
  return tx
    .select({ id: releases.id, description: releases.description, rollback: releases.rollback })
    .from(releases)
    .where(
      and(
        eq(releases.appId, appInternalId),
        eq(releases.status, 'committed'),
        ne(releases.keyId, keyId),
      ),
    )
    .orderBy(asc(releases.sequence))
    .limit(BATCH);
}

type HolderRow = Awaited<ReturnType<typeof activeHolders>>[number];

function checkReactNative(
  input: { payload: string; signature: string },
  key: { appId: string; keyId: string; pem: string },
  holders: HolderRow[],
): Checked {
  const bytes = Buffer.from(input.payload, 'base64');
  const text = bytes.toString('utf8');
  if (bytes.toString('base64') !== input.payload || !Buffer.from(text, 'utf8').equals(bytes)) {
    throw bad('the payload must be base64 of UTF-8 JSON.');
  }
  const signer = holders.find((h) =>
    ed25519Verify(ed25519FromRaw(h.ed25519PublicKey), bytes, input.signature),
  );
  if (!signer) throw bad('the signature is not from this organization’s recovery keys.');
  let cert: Record<string, unknown>;
  try {
    cert = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw bad('the payload is not JSON.');
  }
  if (cert.type !== 'otaKeyCertificate') throw bad('type must be otaKeyCertificate.');
  if (cert.appId !== key.appId) throw bad('it is for another app.');
  if (cert.keyId !== key.keyId) throw bad('it is for another key.');
  if (cert.publicKey !== rawEd25519(key.pem)) throw bad('the public key is not this key’s.');
  const serial = cert.serial;
  if (typeof serial !== 'number' || !Number.isInteger(serial) || serial < 1) {
    throw bad('serial must be a whole number from 1.');
  }
  return {
    serial,
    holder: signer.holder as Holder,
    keyCertificate: text,
    keyCertificateSignature: input.signature,
    certificateChainPem: null,
    certificateNotAfter: null,
  };
}

const spki = (pem: string) =>
  createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');

function checkExpo(
  input: { chain: string[]; serial: number },
  keyPem: string,
  holders: HolderRow[],
): Checked {
  const root = holders.find((h) => h.holder === 1);
  const two = holders.find((h) => h.holder === 2);
  if (!root) throw noRecoverySet();
  if (input.chain.length < 1 || input.chain.length > 2) {
    throw bad('send the leaf, and holder 2’s certificate when holder 2 signed.');
  }
  if (
    input.chain.length === 2 &&
    (!two || spki(certPem(input.chain[1]!)) !== spki(certPem(two.certificatePem)))
  ) {
    throw bad('the second certificate must be holder 2’s.');
  }
  let leaf;
  try {
    leaf = validateChain(input.chain, root.certificatePem);
  } catch (err) {
    if (err instanceof ChainError) throw bad(err.message);
    throw err;
  }
  if (spki(certificatePublicKeyPem(leaf)) !== spki(keyPem)) {
    throw bad('the leaf certificate is for another key.');
  }
  const days = (leaf.validity.notAfter.getTime() - leaf.validity.notBefore.getTime()) / DAY_MS;
  if (days > MAX_LEAF_DAYS) {
    throw new ApiError(
      'certificate_too_long',
      422,
      `Key certificate refused: an Expo signing certificate lasts at most ${MAX_LEAF_DAYS} days.`,
    );
  }
  if (!Number.isInteger(input.serial) || input.serial < 1) {
    throw bad('serial must be a whole number from 1.');
  }
  return {
    serial: input.serial,
    holder: input.chain.length === 2 ? 2 : 1,
    keyCertificate: null,
    keyCertificateSignature: null,
    certificateChainPem: input.chain.map(endLine).join(''),
    certificateNotAfter: leaf.validity.notAfter,
  };
}

/** The certificate's public key PEM (for comparing two certificates' keys). */
function certPem(certificate: string): string {
  return createPublicKey({ key: certificate, format: 'pem' })
    .export({ type: 'spki', format: 'pem' })
    .toString();
}

/** A PEM block ending in a newline, so blocks can be joined. */
const endLine = (pem: string) => (pem.endsWith('\n') ? pem : `${pem}\n`);
