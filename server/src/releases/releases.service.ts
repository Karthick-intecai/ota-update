import { randomUUID } from 'node:crypto';
import { funnelFor, type Funnel } from '../funnel/read';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNotNull, lt, lte } from 'drizzle-orm';
import { audit } from '../audit/audit';
import type { Principal } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Config } from '../config';
import type { Db, Tx } from '../db/client';
import { appKeys, appSequences, blobs, releaseFiles, releases } from '../db/schema';
import { ApiError, notFound, type FieldError } from '../http/api-error';
import { DEFAULT_PAGE_SIZE } from '../http/pagination';
import type { RequestContext } from '../http/request-context';
import { enqueuePatchJobs } from '../patches/enqueue';
import { resolveApp, type AppRow, type Platform } from '../projects/catalog.service';
import {
  BlobStore,
  blobKey,
  stagingKey,
  stagingPrefix,
  verifyKey,
  verifyPrefix,
} from '../storage/blob-store';
import { KeySafeError, transitKeyName, type KeySafe } from '../keys/key-safe';
import { safeKeyType } from '../keys/managed-key';
import { CONFIG, DB, KEY_SAFE } from '../tokens';
import { checkerFor, type DraftFacts, type Mismatch, type Protocol } from './protocols';

/** Limits from the spec (§6.2). */
export const MAX_FILES = 2000;
export const MAX_FILE_BYTES = 52_428_800;
export const MAX_RELEASE_BYTES = 209_715_200;
const UPLOAD_TTL_SECONDS = 15 * 60;
const DRAFT_TTL_MS = 60 * 60 * 1000;

export type ReleaseRow = typeof releases.$inferSelect;
export type ReleaseFileRow = typeof releaseFiles.$inferSelect;

export interface AppPath {
  project: string;
  app: string;
}

export interface DraftFileInput {
  path: string;
  role: 'launch' | 'asset';
  sha256: string;
  size: number;
  contentType: string;
}

export interface DraftInput {
  platform: Platform;
  runtimeVersion: string;
  message?: string;
  metadata?: Record<string, unknown>;
  files: DraftFileInput[];
}

export interface CommitInput {
  keyId: string;
  description: string;
  /** Required for a customer key; must be absent for a managed key (the key safe signs). */
  descriptionSignature?: string;
  rollback: string;
  rollbackSignature?: string;
}

export interface DraftView {
  id: string;
  sequence: number;
  rollbackSequence: number;
  createdAt: string;
  rollbackCommitTime: string;
  expiresAt: string;
  protocol: Protocol;
  assetBaseUrl: string;
  uploads: { sha256: string; url: string; headers: Record<string, string> }[];
}

export interface ReleaseView {
  id: string;
  platform: string;
  runtimeVersion: string;
  protocol: string;
  status: string;
  sequence: number;
  createdAt: string;
  committedAt: string | null;
  message: string | null;
  metadata: unknown;
  /** The `keyId` of the app key that signed it (e.g. `main`), as in Expo's signature header. */
  keyId: string | null;
  files: { path: string; role: string; sha256: string; size: number; contentType: string }[];
  /** Update funnel numbers (list and detail only; spec Phase 2.6 §4). */
  funnel?: Funnel;
}

export interface ReleaseDetails extends ReleaseView {
  description: string | null;
  descriptionSignature: string | null;
  rollback: string | null;
  rollbackSignature: string | null;
}

const unprocessable = (code: string, message: string, fields?: FieldError[]) =>
  new ApiError(code, 422, message, fields);
const conflictWith = (code: string, message: string) => new ApiError(code, 409, message);

/** Who opened a draft, for `releases.created_by`. */
function actorLabel(p: Principal): string {
  return p.kind === 'ci' ? `ci_token:${p.tokenId}` : `user:${p.userId}`;
}

/** A relative path with no empty, `.` or `..` segment and no backslash. */
function isSafePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024 || path.startsWith('/') || path.includes('\\')) {
    return false;
  }
  return path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** Set-level rules zod can't express per file (POC 4's artifact-set rules plus the size limits). */
export function artifactSetProblems(files: DraftFileInput[]): FieldError[] {
  const problems: FieldError[] = [];
  const launches = files.filter((f) => f.role === 'launch').length;
  if (launches !== 1) {
    problems.push({ path: 'files', message: `Needs exactly one launch file (found ${launches}).` });
  }
  const seenPaths = new Set<string>();
  const sizeOfSha = new Map<string, number>();
  let total = 0;
  files.forEach((f, i) => {
    if (!isSafePath(f.path)) {
      problems.push({ path: `files.${i}.path`, message: 'Must be a safe relative path.' });
    }
    if (seenPaths.has(f.path)) {
      problems.push({ path: `files.${i}.path`, message: 'Is listed twice.' });
    }
    seenPaths.add(f.path);
    const known = sizeOfSha.get(f.sha256);
    if (known !== undefined && known !== f.size) {
      problems.push({
        path: `files.${i}.size`,
        message: 'Differs from another file with this hash.',
      });
    }
    sizeOfSha.set(f.sha256, f.size);
    total += f.size;
  });
  if (total > MAX_RELEASE_BYTES) {
    problems.push({ path: 'files', message: `The release is over ${MAX_RELEASE_BYTES} bytes.` });
  }
  return problems;
}

const iso = (d: Date) => d.toISOString();
const assetBaseUrl = (config: Config, app: AppRow) =>
  `${config.deliveryUrl.replace(/\/+$/, '')}/v1/assets/${app.id}`;
const protocolOf = (app: AppRow): Protocol => checkerFor(app.framework).protocol;

function toView(r: ReleaseRow, files: ReleaseFileRow[], keyPublicId: string | null): ReleaseView {
  return {
    id: r.id,
    platform: r.platform,
    runtimeVersion: r.runtimeVersion,
    protocol: r.protocol,
    status: r.status,
    sequence: r.sequence,
    createdAt: iso(r.createdAt),
    committedAt: r.committedAt ? iso(r.committedAt) : null,
    message: r.message,
    metadata: r.metadata,
    keyId: keyPublicId,
    files: files
      .sort((a, b) => a.ord - b.ord)
      .map((f) => ({
        path: f.path,
        role: f.role,
        sha256: f.sha256,
        size: f.size,
        contentType: f.contentType,
      })),
  };
}

/** A committed release of `appId` (any platform and runtime), or null. */
export async function getCommittedRelease(
  tx: Tx,
  appId: string,
  releaseId: string,
): Promise<ReleaseRow | null> {
  const [row] = await tx
    .select()
    .from(releases)
    .where(
      and(eq(releases.appId, appId), eq(releases.id, releaseId), eq(releases.status, 'committed')),
    );
  return row ?? null;
}

/**
 * Marks the tenant's drafts past `expiresAt` as expired and deletes their staged uploads. Runs in
 * the caller's org-scoped transaction (row-level security hides other orgs). Returns how many.
 */
export async function expireDrafts(tx: Tx, store: BlobStore, now: Date): Promise<number> {
  const expired = await tx
    .update(releases)
    .set({ status: 'expired' })
    .where(and(eq(releases.status, 'draft'), lte(releases.expiresAt, now)))
    .returning({ id: releases.id, orgId: releases.orgId });
  for (const r of expired) await store.deletePrefix(stagingPrefix(r.orgId, r.id));
  return expired.length;
}

/** S3's "no such key" (a staged file that was never uploaded). */
function isMissingObject(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

const sameBytes = (a: Buffer | null, b: Buffer) => a !== null && Buffer.compare(a, b) === 0;

/**
 * Release drafts and commits (spec §6.2). The server allocates the release id, sequence and time,
 * hands out upload links for files the org lacks, and at commit verifies the customer-signed
 * description and rollback command against the app's active key and the draft, byte for byte.
 */
@Injectable()
export class ReleasesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(BlobStore) private readonly store: BlobStore,
    @Inject(KEY_SAFE) private readonly safe: KeySafe,
  ) {}

  async draft(ctx: RequestContext, path: AppPath, input: DraftInput): Promise<DraftView> {
    const problems = artifactSetProblems(input.files);
    if (problems.length > 0) {
      throw unprocessable(
        'invalid_artifact_set',
        'The file list is not a valid release.',
        problems,
      );
    }
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      if (!app.platforms.includes(input.platform)) {
        throw unprocessable('platform_not_enabled', `This app has no ${input.platform} platform.`, [
          { path: 'platform', message: 'Is not one of the app’s platforms.' },
        ]);
      }
      const orgId = ctx.org!.id;
      await tx.insert(appSequences).values({ appId: app.internalId, orgId }).onConflictDoNothing();
      const [counter] = await tx
        .select()
        .from(appSequences)
        .where(eq(appSequences.appId, app.internalId))
        .for('update');
      const sequence = counter!.nextSequence;
      const now = new Date();
      const floor = counter!.lastCreatedAt ? counter!.lastCreatedAt.getTime() + 2 : 0;
      const createdAt = new Date(Math.max(now.getTime(), floor));
      await tx
        .update(appSequences)
        .set({ nextSequence: sequence + 2, lastCreatedAt: createdAt })
        .where(eq(appSequences.appId, app.internalId));

      const id = randomUUID();
      const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS);
      await tx.insert(releases).values({
        id,
        orgId,
        appId: app.internalId,
        platform: input.platform,
        runtimeVersion: input.runtimeVersion,
        protocol: protocolOf(app),
        sequence,
        createdAt,
        expiresAt,
        message: input.message ?? null,
        metadata: input.metadata ?? {},
        createdBy: actorLabel(ctx.principal),
      });
      await tx
        .insert(releaseFiles)
        .values(input.files.map((f, ord) => ({ orgId, releaseId: id, ord, ...f })));

      const shas = [...new Set(input.files.map((f) => f.sha256))];
      const present = new Set(
        (
          await tx.select({ sha256: blobs.sha256 }).from(blobs).where(inArray(blobs.sha256, shas))
        ).map((r) => r.sha256),
      );
      const uploads: DraftView['uploads'] = [];
      for (const sha of shas) {
        if (present.has(sha)) continue;
        const size = input.files.find((f) => f.sha256 === sha)!.size;
        uploads.push({
          sha256: sha,
          url: await this.store.presignPut(stagingKey(orgId, id, sha), size, UPLOAD_TTL_SECONDS),
          headers: { 'content-length': String(size) },
        });
      }
      return {
        id,
        sequence,
        rollbackSequence: sequence + 1,
        createdAt: iso(createdAt),
        rollbackCommitTime: iso(new Date(createdAt.getTime() + 1)),
        expiresAt: iso(expiresAt),
        protocol: protocolOf(app),
        assetBaseUrl: assetBaseUrl(this.config, app),
        uploads,
      };
    });
  }

  async commit(
    ctx: RequestContext,
    path: AppPath,
    id: string,
    input: CommitInput,
  ): Promise<ReleaseView> {
    const description = Buffer.from(input.description, 'base64');
    const rollback = Buffer.from(input.rollback, 'base64');
    const now = new Date();

    // 1. Everything that needs no storage access: state, key, signatures, consistency.
    const checked = await tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const release = await this.findRelease(tx, app, id);
      const files = await this.filesOf(tx, id);
      if (release.status === 'committed') {
        return { done: await this.sameCommit(tx, release, files, description, rollback, input) };
      }
      if (release.status === 'expired' || release.expiresAt <= now) {
        throw conflictWith('draft_expired', 'This draft expired; open a new one.');
      }
      await this.refuseIfStale(tx, release);
      const checker = checkerFor(app.framework);
      const [key] = await tx
        .select()
        .from(appKeys)
        .where(and(eq(appKeys.appId, app.internalId), eq(appKeys.keyId, input.keyId)));
      if (!key || key.status !== 'active') {
        throw unprocessable('key_not_active', 'That key is not an active key of this app.', [
          { path: 'keyId', message: 'Is not an active key of this app.' },
        ]);
      }
      // Recovery keys: once a holder has certified a key of this app, phones refuse any key without
      // a certificate, so a release signed by one would never install.
      if (key.custody === 'managed' && key.serial === null) {
        const [current] = await tx
          .select({ keyId: appKeys.keyId, serial: appKeys.serial })
          .from(appKeys)
          .where(
            and(
              eq(appKeys.appId, app.internalId),
              eq(appKeys.status, 'active'),
              isNotNull(appKeys.serial),
            ),
          )
          .orderBy(desc(appKeys.serial))
          .limit(1);
        if (current) {
          throw unprocessable(
            'key_not_current',
            `This app signs with key "${current.keyId}" (recovery serial ${current.serial}); phones refuse keys a recovery holder hasn't certified.`,
            [
              {
                path: 'keyId',
                message: `Use "${current.keyId}", or certify this key with \`ota recovery\`.`,
              },
            ],
          );
        }
      }
      if (key.algorithm !== checker.algorithm) {
        throw unprocessable(
          'key_algorithm_mismatch',
          `This app's releases are signed with ${checker.algorithm}.`,
          [{ path: 'keyId', message: `Must be a ${checker.algorithm} key.` }],
        );
      }
      const managed = key.custody === 'managed';
      const sent = [input.descriptionSignature, input.rollbackSignature];
      if (managed && sent.some((x) => x !== undefined)) {
        throw unprocessable(
          'signature_not_expected',
          'This key is managed by the key safe, which signs the release; send no signatures.',
          [
            { path: 'descriptionSignature', message: 'Leave out for a managed key.' },
            { path: 'rollbackSignature', message: 'Leave out for a managed key.' },
          ],
        );
      }
      if (!managed) {
        const missing = (['descriptionSignature', 'rollbackSignature'] as const).filter(
          (f) => input[f] === undefined,
        );
        if (missing.length > 0) {
          throw new ApiError(
            'validation_failed',
            422,
            'The request is not valid.',
            missing.map((path) => ({ path, message: 'Required for a key you hold.' })),
          );
        }
        for (const [field, bytes, sig] of [
          ['description', description, input.descriptionSignature!],
          ['rollback', rollback, input.rollbackSignature!],
        ] as const) {
          if (!checker.verify(key.publicKeyPem, bytes, sig)) {
            throw unprocessable('bad_signature', `The ${field} signature does not verify.`, [
              { path: `${field}Signature`, message: 'Does not verify with the key.' },
            ]);
          }
        }
      }
      const facts: DraftFacts = {
        releaseId: release.id,
        sequence: release.sequence,
        createdAt: release.createdAt,
        runtimeVersion: release.runtimeVersion,
        platform: release.platform as Platform,
        assetBaseUrl: assetBaseUrl(this.config, app),
        files: files.map((f) => ({ ...f, role: f.role as 'launch' | 'asset' })),
      };
      const asFields = (prefix: string, list: Mismatch[]) =>
        list.map((m) => ({ path: `${prefix}.${m.field}`, message: m.message }));
      const descProblems = checker.checkDescription(description, facts);
      if (descProblems.length > 0) {
        throw unprocessable(
          'description_mismatch',
          'The signed description does not match the draft.',
          asFields('description', descProblems),
        );
      }
      const rollbackProblems = checker.checkRollback(rollback, facts);
      if (rollbackProblems.length > 0) {
        throw unprocessable(
          'rollback_mismatch',
          'The signed rollback command does not match the draft.',
          asFields('rollback', rollbackProblems),
        );
      }
      const verified = new Set(
        (
          await tx
            .select({ sha256: blobs.sha256 })
            .from(blobs)
            .where(inArray(blobs.sha256, [...new Set(files.map((f) => f.sha256))]))
        ).map((r) => r.sha256),
      );
      return {
        done: null,
        files,
        keyRowId: key.id,
        keyPublicId: key.keyId,
        verified,
        managed: managed
          ? {
              name: transitKeyName(app.internalId, key.keyId),
              framework: app.framework,
              publicKeyPem: key.publicKeyPem,
            }
          : null,
      };
    });
    if (checked.done) return checked.done;

    // 1b. A managed key: the key safe signs the checked bytes (503 if it can't; nothing is stored).
    let signatures = {
      description: input.descriptionSignature!,
      rollback: input.rollbackSignature!,
    };
    if (checked.managed) {
      const { name, framework, publicKeyPem } = checked.managed;
      const type = safeKeyType(framework);
      signatures = {
        description: await this.safe.sign(name, description, type),
        rollback: await this.safe.sign(name, rollback, type),
      };
      // Phones trust the recorded key: a key safe holding another key under this name (restored,
      // re-created) must not produce releases every phone rejects.
      const checker = checkerFor(framework);
      if (
        !checker.verify(publicKeyPem, description, signatures.description) ||
        !checker.verify(publicKeyPem, rollback, signatures.rollback)
      ) {
        throw new KeySafeError(`${name}: signature does not verify with the recorded public key`);
      }
    }

    // 2. Hash each staged file once and copy it to its content address (outside a transaction).
    const orgId = ctx.org!.id;
    const fresh: { sha256: string; size: number }[] = [];
    const seen = new Set<string>(checked.verified);
    for (const [i, f] of checked.files!.entries()) {
      if (seen.has(f.sha256)) continue;
      seen.add(f.sha256);
      // Copy to a key no upload link reaches, then hash that copy: bytes re-PUT to the staging link
      // after this point can't reach the content address.
      const verifying = verifyKey(orgId, id, f.sha256);
      const copied = await this.store
        .copy(stagingKey(orgId, id, f.sha256), verifying)
        .then(() => true)
        .catch((err: unknown) => {
          if (isMissingObject(err)) return false;
          throw err;
        });
      const staged = copied ? await this.store.hashAndSize(verifying) : null;
      if (!staged) {
        throw unprocessable('blob_missing', `${f.path} was never uploaded.`, [
          { path: `files.${i}`, message: `${f.path} was never uploaded.` },
        ]);
      }
      if (staged.sha256 !== f.sha256 || staged.size !== f.size) {
        throw unprocessable('blob_mismatch', `${f.path} does not match its hash or size.`, [
          { path: `files.${i}`, message: `${f.path} does not match its hash or size.` },
        ]);
      }
      await this.store.copy(verifying, blobKey(orgId, f.sha256));
      fresh.push({ sha256: f.sha256, size: f.size });
    }

    // 3. Record it, unless a concurrent commit won.
    const view = await tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      // Commits of one app take its sequence row first, so the stale-draft check below sees every
      // commit that finished before this one (two drafts can't both pass it at once).
      await tx
        .select({ appId: appSequences.appId })
        .from(appSequences)
        .where(eq(appSequences.appId, app.internalId))
        .for('update');
      const [release] = await tx
        .select()
        .from(releases)
        .where(and(eq(releases.appId, app.internalId), eq(releases.id, id)))
        .for('update');
      if (!release) throw notFound('No such release.');
      if (release.status === 'committed') {
        return this.sameCommit(tx, release, checked.files!, description, rollback, input);
      }
      await this.refuseIfStale(tx, release);
      // The key may have been retired (an emergency rotation) while the key safe signed. Holding it
      // FOR SHARE makes a rotation that starts now wait, then re-sign this release with the new key.
      const [signer] = await tx
        .select({ status: appKeys.status })
        .from(appKeys)
        .where(eq(appKeys.id, checked.keyRowId!))
        .for('share');
      if (signer?.status !== 'active') {
        throw unprocessable(
          'key_not_active',
          'That key was retired while this release was signed.',
          [{ path: 'keyId', message: 'Is not an active key of this app.' }],
        );
      }
      if (fresh.length > 0) {
        await tx
          .insert(blobs)
          .values(fresh.map((b) => ({ orgId, ...b })))
          .onConflictDoNothing();
      }
      const [row] = await tx
        .update(releases)
        .set({
          status: 'committed',
          keyId: checked.keyRowId!,
          description,
          descriptionSignature: signatures.description,
          rollback,
          rollbackSignature: signatures.rollback,
          committedAt: new Date(),
        })
        .where(eq(releases.id, id))
        .returning();
      await audit(
        tx,
        ctx,
        'release.created',
        { type: 'release', id },
        {
          sequence: { to: row!.sequence },
          runtimeVersion: { to: row!.runtimeVersion },
          platform: { to: row!.platform },
          custody: { to: checked.managed ? 'managed' : 'customer' },
        },
      );
      await enqueuePatchJobs(tx, row!);
      return toView(row!, checked.files!, checked.keyPublicId!);
    });
    await this.store.deletePrefix(stagingPrefix(orgId, id));
    await this.store.deletePrefix(verifyPrefix(orgId, id));
    return view;
  }

  list(
    ctx: RequestContext,
    path: AppPath,
    query: {
      platform?: Platform;
      runtimeVersion?: string;
      status?: 'draft' | 'committed' | 'expired';
      limit?: number;
      cursor?: string;
    },
  ): Promise<{ items: ReleaseView[]; nextCursor: string | null }> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const limit = query.limit ?? DEFAULT_PAGE_SIZE;
      let before: number | undefined;
      if (query.cursor) {
        const [c] = await tx
          .select({ sequence: releases.sequence })
          .from(releases)
          .where(and(eq(releases.appId, app.internalId), eq(releases.id, query.cursor)));
        before = c?.sequence;
      }
      const rows = await tx
        .select()
        .from(releases)
        .where(
          and(
            eq(releases.appId, app.internalId),
            eq(releases.status, query.status ?? 'committed'),
            query.platform ? eq(releases.platform, query.platform) : undefined,
            query.runtimeVersion ? eq(releases.runtimeVersion, query.runtimeVersion) : undefined,
            before !== undefined ? lt(releases.sequence, before) : undefined,
          ),
        )
        .orderBy(desc(releases.sequence))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const files = page.length
        ? await tx
            .select()
            .from(releaseFiles)
            .where(
              inArray(
                releaseFiles.releaseId,
                page.map((r) => r.id),
              ),
            )
            .orderBy(asc(releaseFiles.ord))
        : [];
      const keyIds = await this.keyPublicIds(tx, page);
      const funnels = await funnelFor(
        tx,
        page.map((r) => r.id),
      );
      const items = page.map((r) => ({
        ...toView(
          r,
          files.filter((f) => f.releaseId === r.id),
          r.keyId ? (keyIds.get(r.keyId) ?? null) : null,
        ),
        funnel: funnels.get(r.id)!,
      }));
      return { items, nextCursor: rows.length > limit ? page[page.length - 1]!.id : null };
    });
  }

  get(ctx: RequestContext, path: AppPath, id: string): Promise<ReleaseDetails> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const release = await this.findRelease(tx, app, id);
      const files = await this.filesOf(tx, id);
      const keyIds = await this.keyPublicIds(tx, [release]);
      const funnels = await funnelFor(tx, [release.id]);
      return {
        ...toView(release, files, release.keyId ? (keyIds.get(release.keyId) ?? null) : null),
        funnel: funnels.get(release.id)!,
        description: release.description?.toString('base64') ?? null,
        descriptionSignature: release.descriptionSignature,
        rollback: release.rollback?.toString('base64') ?? null,
        rollbackSignature: release.rollbackSignature,
      };
    });
  }

  /** The update funnel of one release of the app (spec Phase 2.6 §4). */
  funnel(ctx: RequestContext, path: AppPath, id: string): Promise<Funnel> {
    return tenantTx(this.db, ctx, async (tx) => {
      const app = await resolveApp(tx, ctx, path.project, path.app);
      const release = await this.findRelease(tx, app, id);
      return (await funnelFor(tx, [release.id])).get(release.id)!;
    });
  }

  private async findRelease(tx: Tx, app: AppRow, id: string): Promise<ReleaseRow> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('No such release.');
    const [release] = await tx
      .select()
      .from(releases)
      .where(and(eq(releases.appId, app.internalId), eq(releases.id, id)));
    if (!release) throw notFound('No such release.');
    return release;
  }

  private filesOf(tx: Tx, releaseId: string): Promise<ReleaseFileRow[]> {
    return tx
      .select()
      .from(releaseFiles)
      .where(eq(releaseFiles.releaseId, releaseId))
      .orderBy(asc(releaseFiles.ord));
  }

  private async keyPublicIds(tx: Tx, rows: ReleaseRow[]): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map((r) => r.keyId).filter((k): k is string => k !== null))];
    if (ids.length === 0) return new Map();
    const keys = await tx
      .select({ id: appKeys.id, publicId: appKeys.keyId })
      .from(appKeys)
      .where(inArray(appKeys.id, ids));
    return new Map(keys.map((k) => [k.id, k.publicId]));
  }

  /** A newer release of the same app, platform and runtime is already committed: 409. */
  private async refuseIfStale(tx: Tx, release: ReleaseRow): Promise<void> {
    const [newer] = await tx
      .select({ id: releases.id })
      .from(releases)
      .where(
        and(
          eq(releases.appId, release.appId),
          eq(releases.platform, release.platform),
          eq(releases.runtimeVersion, release.runtimeVersion),
          eq(releases.status, 'committed'),
          gt(releases.sequence, release.sequence),
        ),
      )
      .limit(1);
    if (newer) {
      throw conflictWith(
        'stale_draft',
        'A newer release for this platform and runtime is already committed; open a new draft.',
      );
    }
  }

  /** A retried commit: the same bytes answer with the release, anything else is 409. */
  private async sameCommit(
    tx: Tx,
    release: ReleaseRow,
    files: ReleaseFileRow[],
    description: Buffer,
    rollback: Buffer,
    input: CommitInput,
  ): Promise<ReleaseView> {
    const same =
      sameBytes(release.description, description) &&
      sameBytes(release.rollback, rollback) &&
      // A managed commit sends no signatures: the stored ones are the key safe's.
      (input.descriptionSignature === undefined ||
        release.descriptionSignature === input.descriptionSignature) &&
      (input.rollbackSignature === undefined ||
        release.rollbackSignature === input.rollbackSignature);
    if (!same) {
      throw conflictWith(
        'already_committed',
        'This release is already committed with other bytes.',
      );
    }
    const keyIds = await this.keyPublicIds(tx, [release]);
    return toView(release, files, release.keyId ? (keyIds.get(release.keyId) ?? null) : null);
  }
}
