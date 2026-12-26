# Phase 2.2 Release Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Server-side release pipeline: deduplicated uploads, customer-signed release records verified at commit, channel deployments with rollout/pause/rollback, a device lookup function and a bsdiff patch worker.

**Architecture:** New NestJS modules in `server/src/` (`storage/`, `releases/`, `deployments/`, `patches/`) on top of the Phase 2.1 request pipeline (`@Requires`, `tenantTx`, `audit`, RLS). Signed bytes are stored and never rebuilt; one checker module per protocol (`expo-updates-v1`, `native-v1`) verifies them against the draft. Blobs live in SeaweedFS through the plain S3 API, namespaced per organization; patch jobs are a Postgres table claimed with `FOR UPDATE SKIP LOCKED`.

**Tech Stack:** NestJS 12 on Fastify, Drizzle + Postgres 17 (FORCE RLS), zod, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, node `crypto` (Ed25519, RSA), `bsdiff`/`bspatch` binaries, Vitest against real Postgres + SeaweedFS.

**Spec:** `docs/superpowers/specs/2026-12-25-phase-2-release-pipeline-design.md` (§6.8 holds the builder-check calls; it wins over anything here).

## Global Constraints

- Follow Phase 2.1 patterns exactly: `@Requires(permission, { envParam })` or `@Public` on every route; all tenant reads/writes in `tenantTx(db, ctx, fn)`; `audit(tx, ctx, action, target, changes?)` in the same transaction; errors via `ApiError` as `{error:{code,message,fields?}}`; zod bodies via `ZodPipe`; a foreign org's ids → 404; every route in OpenAPI (`server/test/openapi.test.ts`).
- Every new table has `org_id uuid not null`, FORCE RLS with the uniform policy `org_id = nullif(current_setting('ota.org_id', true), '')::uuid`, grants to `ota_app` only for what the code does; migration owned by `ota_owner`. No `BYPASSRLS`. Exactly one new SECURITY DEFINER function, `patch_due_orgs(max int)` (Task 9), added to the `db-guard` allowlist; no other.
- The server never holds or uses a private key. Tests generate keys per run (`crypto.generateKeyPairSync`).
- Protocol follows framework: `expo` app → `expo-updates-v1` + key algorithm `rsa-v1_5-sha256`; `react-native` app → `native-v1` + `ed25519`.
- Sequence numbers per app: description `2k`, rollback `2k+1`, next release `2k+2`. `createdAt` per app strictly increasing: `max(now, last createdAt + 2 ms)`; rollback `commitTime = createdAt + 1 ms`.
- Limits: ≤ 2,000 files per release, each ≤ 50 MB (52,428,800 bytes), total ≤ 200 MB (209,715,200 bytes); upload links live 15 min; drafts expire after 1 hour.
- Asset URL: `<OTA_DELIVERY_URL>/v1/assets/<app public id>/<sha256>` (`OTA_DELIVERY_URL` defaults to the server's `publicUrl`).
- Storage keys: blobs `server/orgs/<org uuid>/blobs/<sha256>`, staging `server/orgs/<org uuid>/uploads/<release id>/<sha256>`, patches `server/orgs/<org uuid>/patches/<from>-<to>`. Bucket `ota-artifacts`. Config: `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_FORCE_PATH_STYLE`.
- Rollout bucket: `parseInt(sha256hex(deviceId + ":" + currentReleaseId).slice(0, 8), 16) % 100`; device is in the rollout when bucket < `rolloutPercent`.
- Patches: launch file only, from up to the **3** most recent earlier committed releases (same app, platform, runtime); drop a patch ≥ 70% of the target size; 3 attempts then `failed`.
- `poc/`, `cli/`, `sdk/` are not modified. Local dev runs only postgres, s3, mail.

## Review Focus

1. A commit whose description lists the right hashes but a different asset URL host or path → must be refused (`422 description_mismatch`), or devices fetch from somewhere the customer didn't sign for. Test in Task 6.
2. Two drafts open at once for the same app/platform/runtime, committed newest-first → the older one's commit is `409 stale_draft`, never silently live with a lower sequence. Test in Task 6.
3. A blob uploaded by org A is never reported "present" to org B for the same sha256 (B still gets an upload link). Test in Task 5.
4. A device whose `currentReleaseId` is a release from another runtime or another app → lookup returns `none` or the right release for its own runtime, never errors or crosses. Test in Task 8.
5. A staged file whose bytes don't match its declared size or sha256 (truncated or swapped upload) → commit `422 blob_mismatch` naming the path; nothing becomes a verified blob. Test in Task 6.

---

### Task 1: The `-base-bytecode` boot check (research, local emulator)

Non-blocking for later tasks; may run any time before the final review. Needs the Android emulator; not part of CI.

**Files:**
- Create: `docs/research/poc/poc-3-base-bytecode-boot.md`
- Create: `docs/research/poc/poc-3-base-bytecode-boot/` (logcat excerpt, screenshot)

- [ ] **Step 1:** Build the RN demo (`examples/rn-app`) Android release bundle twice with the project's own `hermesc`: release A normally, release B (one visible text change) with `-base-bytecode <A.hbc>`. Record both commands.
- [ ] **Step 2:** Install the app with A embedded (stock build), then replace the bundle file the app loads with B (`adb push` into the app's files or rebuild with B embedded) and cold-start.
- [ ] **Step 3:** Expected: the app renders B's text with no Hermes bytecode error in logcat. Record PASS/FAIL, the hermesc version, the emulator API level and evidence.
- [ ] **Step 4:** Commit the note: `docs: POC 3 -base-bytecode boot check`. If FAIL, add one line to the note: "MVP patches use plain bsdiff on normally compiled bundles (POC 3: 38.7% median)".

### Task 2: Storage config and `BlobStore`

**Files:**
- Modify: `server/src/config.ts`, `server/test/config.test.ts`, `scripts/setup-env.sh`, `server/test/setup-env.test.ts`, `infra/.env.example`, `.github/workflows/ci.yml` (only if S3 env isn't already present for the server job)
- Create: `server/src/storage/blob-store.ts`, `server/src/storage/storage.module.ts`
- Test: `server/test/blob-store.test.ts`
- Dependencies: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` in `server/package.json`

**Interfaces:**
- Produces: `Config.s3: { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string; forcePathStyle: boolean }`, `Config.deliveryUrl: string`.
- Produces in `blob-store.ts`:
  - `blobKey(orgId, sha256)`, `stagingKey(orgId, releaseId, sha256)`, `patchKey(orgId, fromSha, toSha)` → string (paths from Global Constraints)
  - `class BlobStore { presignPut(key: string, contentLength: number, ttlSeconds = 900): Promise<string>; exists(key): Promise<boolean>; hashAndSize(key): Promise<{ sha256: string; size: number } | null>; copy(from: string, to: string): Promise<void>; put(key: string, body: Buffer): Promise<void>; get(key): Promise<Buffer>; delete(keys: string[]): Promise<void>; deletePrefix(prefix: string): Promise<number> }`
  - Nest provider token `BlobStore` exported by `StorageModule`.

- [ ] **Step 1: Failing tests.** `config.test.ts`: `loads S3 settings and defaults forcePathStyle to true, region to us-east-1`; `refuses a missing S3_ENDPOINT with ConfigError naming it`; `deliveryUrl defaults to publicUrl`. `setup-env.test.ts`: `writes S3_* from infra/s3-config.json without overwriting existing values`. `blob-store.test.ts` (real SeaweedFS): `presigned PUT uploads bytes that hashAndSize reads back` (sha256 + size equal); `a presigned PUT with a larger body than signed is refused` (expect non-2xx; if SeaweedFS ignores signed Content-Length, assert and record via `it.skip` with a reason — Ruling allowed, spec §6.8.7 says "when supported"); `hashAndSize of a missing key is null`; `copy then get returns identical bytes`; `deletePrefix removes only keys under it`.
- [ ] **Step 2:** Run `pnpm --filter @ota/server test -- config blob-store setup-env` → FAIL (missing exports).
- [ ] **Step 3:** Implement. `hashAndSize` streams `GetObject` through `crypto.createHash('sha256')`. Each test uses a unique org uuid prefix and cleans it with `deletePrefix`.
- [ ] **Step 4:** Same command → PASS. Then `pnpm --filter @ota/server lint && pnpm --filter @ota/server typecheck`.
- [ ] **Step 5: Commit** `feat(server): S3 storage config and BlobStore`.

### Task 3: Schema, migration and RLS for the release tables

**Files:**
- Create: `server/src/db/schema/releases.ts`; export from `server/src/db/schema/index.ts`
- Create: `server/drizzle/0005_release_pipeline.sql` (via `pnpm --filter @ota/server db:generate`, then hand-add RLS + grants as 0001 does)
- Test: `server/test/db-release-rls.test.ts`

**Interfaces (Drizzle names; columns snake_case in SQL):**
- `blobs`: `orgId`, `sha256` (text, 64 hex), `size` (bigint), `verifiedAt`; PK `(org_id, sha256)`.
- `appSequences`: `orgId`, `appId` (PK), `nextSequence` (bigint, starts 0), `lastCreatedAt` (timestamptz null).
- `releases`: `id` (uuid PK), `orgId`, `appId`, `platform` (`android|ios`), `runtimeVersion`, `protocol` (`expo-updates-v1|native-v1`), `status` (`draft|committed|expired`), `sequence` (bigint, even), `createdAt` (the allocated time, ms precision), `expiresAt`, `message`, `metadata` (jsonb), `keyId` (uuid null → `app_keys.id`), `description` (bytea null), `descriptionSignature` (text null), `rollback` (bytea null), `rollbackSignature` (text null), `committedAt`, `createdBy` (text actor). Unique `(app_id, sequence)`. Composite FK `(app_id, org_id)` → apps.
- `releaseFiles`: `orgId`, `releaseId`, `ord`, `role` (`launch|asset`), `path`, `sha256`, `size`, `contentType`; PK `(release_id, ord)`; unique `(release_id, path)`.
- `deployments`: `id`, `orgId`, `channelId`, `platform`, `runtimeVersion`, `currentReleaseId`, `previousReleaseId` (null), `rolloutPercent` (int 0–100 check), `paused` (bool), `rolledBackAt` (null), `rollbackSequence` (bigint null), `updatedAt`; unique `(channel_id, platform, runtime_version)`.
- `patchJobs`: `id`, `orgId`, `appId`, `fromSha256`, `toSha256`, `status` (`queued|running|done|failed|dropped`), `attempts`, `runAfter`, `lastError`, `updatedAt`; unique `(org_id, from_sha256, to_sha256)`.
- `patches`: `orgId`, `fromSha256`, `toSha256`, `algorithm` (`bsdiff`), `patchSha256`, `size`; PK `(org_id, from_sha256, to_sha256, algorithm)`.

- [ ] **Step 1: Failing test** `db-release-rls.test.ts`, modelled on `db-rls.test.ts`: for each of the 7 tables, `ota_app with ota.org_id=A sees only A's rows and cannot insert a row with org B`; `ota_app with no ota.org_id sees nothing`; `rolloutPercent 101 is refused by a check`; `a release's sequence is unique per app`.
- [ ] **Step 2:** `pnpm --filter @ota/server test -- db-release-rls` → FAIL (relations missing).
- [ ] **Step 3:** Write schema + migration (RLS enable/force, policy, grants select/insert/update; delete only on `releases`, `release_files`, `patch_jobs` for expiry cleanup).
- [ ] **Step 4:** Same → PASS; full `pnpm --filter @ota/server test` stays green (existing `db-roles`/`db-guard` tests check new tables' ownership and RLS).
- [ ] **Step 5: Commit** `feat(server): release pipeline tables with forced RLS`.

### Task 4: `release.create` permission

**Files:**
- Modify: `server/src/authz/permissions.ts`, `server/test/permissions.test.ts`

**Interfaces:**
- Produces: `Permission` gains `'release.create'`; in `DEVELOPER` (and so admin, owner); not viewer. `decide()` for CI: `release.create` → allow when any scope has `publish` (env ignored, "any environment of the project"; the project check is `resolveApp`'s existing CI project filter). Not in `PRODUCTION_ADMIN_ONLY`, not in `NEEDS_FRESH`.

- [ ] **Step 1: Failing tests** in `permissions.test.ts`: `developer may release.create, viewer may not`; `a CI token with publish on staging only may release.create`; `a CI token with read only may not release.create`; `a PAT may release.create for a developer`.
- [ ] **Step 2:** `pnpm --filter @ota/server test -- permissions` → FAIL.
- [ ] **Step 3:** Implement in `decide`/`decideCi`.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(server): release.create permission`.

### Task 5: Protocol checkers (pure)

**Files:**
- Create: `server/src/releases/protocols/types.ts`, `server/src/releases/protocols/expo-updates-v1.ts`, `server/src/releases/protocols/native-v1.ts`, `server/src/releases/protocols/index.ts`
- Test: `server/test/protocols.test.ts`, helper `server/test/helpers/signing.ts`

**Interfaces:**
- `types.ts`:
  ```ts
  export type Protocol = 'expo-updates-v1' | 'native-v1';
  export interface DraftFacts { releaseId: string; sequence: number; createdAt: Date; runtimeVersion: string; platform: 'android' | 'ios'; assetBaseUrl: string;
    files: { ord: number; role: 'launch' | 'asset'; path: string; sha256: string; size: number; contentType: string }[] }
  export interface Mismatch { field: string; message: string }
  export interface ProtocolChecker { protocol: Protocol; algorithm: 'ed25519' | 'rsa-v1_5-sha256';
    verify(publicKeyPem: string, bytes: Buffer, signatureB64: string): boolean;
    checkDescription(bytes: Buffer, draft: DraftFacts): Mismatch[];
    checkRollback(bytes: Buffer, draft: DraftFacts): Mismatch[] }
  ```
- `index.ts`: `checkerFor(framework: 'expo' | 'react-native'): ProtocolChecker`.
- `test/helpers/signing.ts`: `makeEd25519()`, `makeRsa()` → `{ publicKeyPem, sign(bytes): string }`; `expoDescription(draft, overrides?)`, `expoRollback(draft)`, `nativeDescription(draft, overrides?)`, `nativeRollback(draft)` → `Buffer` (the exact shapes in spec §6.8.1). Later tasks' tests use these.

- [ ] **Step 1: Failing tests** (`protocols.test.ts`), for both protocols: `accepts a description built from the draft`; `verify is false for one flipped byte and for the other algorithm's key`; `reports a mismatch for: another release id, another runtime, a missing file, an extra file, a hash that differs, a URL on another host` (Review Focus 1), `a launch asset that is not the draft's launch file`; native only: `reports sequence ≠ draft.sequence` and `platform ≠ draft.platform`; rollback: `accepts the matching rollback`, `refuses commitTime ≠ createdAt + 1 ms`, native `refuses sequence ≠ draft.sequence + 1`, `refuses another runtime or platform`. Expo hashes: `hash` is Base64URL of the sha256, `key` is hex.
- [ ] **Step 2:** `pnpm --filter @ota/server test -- protocols` → FAIL.
- [ ] **Step 3:** Implement with zod schemas over `JSON.parse(bytes)`; invalid JSON → one mismatch `{ field: 'body' }`. RSA verify: `crypto.verify('sha256', bytes, { key, padding: RSA_PKCS1_PADDING }, sig)`; Ed25519: `crypto.verify(null, …)`.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(server): expo-updates-v1 and native-v1 checkers`.

### Task 6: Release draft and commit API

**Files:**
- Create: `server/src/releases/releases.service.ts`, `server/src/releases/releases.controller.ts`; register in `server/src/app.module.ts`
- Test: `server/test/releases.test.ts`

**Interfaces:**
- Routes (base `v1/orgs/:org/projects/:project/apps/:app/releases`):
  - `POST /` `@Requires('release.create')` body `{ platform, runtimeVersion (1–255 chars), message? (≤ 1000), metadata? (object, ≤ 16 KB JSON), files: [{ path, role, sha256, size, contentType }] }` (array order = `ord`) → 201 `{ id, sequence, rollbackSequence, createdAt, rollbackCommitTime, expiresAt, protocol, assetBaseUrl, uploads: [{ sha256, url, headers: { 'content-length': string } }] }`. Platform must be in the app's `platforms` (else 422 `platform_not_enabled`).
  - `POST /:id/commit` `@Requires('release.create')` body `{ keyId (app key public id), description (base64), descriptionSignature (base64), rollback (base64), rollbackSignature (base64) }` → 200 release view.
  - `GET /` `@Requires('org.read')` (paged, filters `platform`, `runtimeVersion`, `status`, default committed) and `GET /:id` → release view `{ id, platform, runtimeVersion, protocol, status, sequence, createdAt, committedAt, message, metadata, keyId, files[] }` (no signed bytes in lists; `GET /:id` adds `description`/`rollback` base64).
- Service produces for later tasks: `getCommittedRelease(tx, appId, releaseId): Promise<ReleaseRow | null>`, `ReleaseRow` type (DB row incl. bytes), `expireDrafts(store, now): Promise<number>` (marks drafts past `expiresAt` as `expired`, deletes their staging prefix).
- Errors: 422 `invalid_artifact_set` (fields), `blob_missing` (path), `blob_mismatch` (path), `key_not_active`, `key_algorithm_mismatch`, `bad_signature` (`description`|`rollback`), `description_mismatch`/`rollback_mismatch` (fields from `Mismatch[]`); 409 `already_committed`, `stale_draft`, `draft_expired`.

- [ ] **Step 1: Failing tests** (`releases.test.ts`, real Postgres + SeaweedFS, keys registered through the existing keys API; both an expo and a react-native app):
  - `draft allocates sequence 0 then 2, rollbackSequence 1 then 3, createdAt strictly increasing by ≥ 2 ms`
  - `draft refuses: no launch file, two launch files, "../x" path, duplicate path, uppercase hash, size 0, 2001 files, a 52428801-byte file, total over 209715200` (422 with `fields`)
  - `draft returns upload links only for files the org lacks` and `the same sha256 verified in org A still gets an upload link in org B` (Review Focus 3)
  - `upload via the returned links then commit → 200 committed; files become verified blobs; staging prefix is empty`
  - `commit refuses a staged file whose bytes differ from its sha256 or size: 422 blob_mismatch naming the path, no blob row` (Review Focus 5); `a file never uploaded: 422 blob_missing`
  - `commit refuses a retired key (key_not_active), an rsa key on a react-native app (key_algorithm_mismatch), a bad signature on either part (bad_signature)`
  - `commit refuses a description with a URL on another host: 422 description_mismatch` (Review Focus 1)
  - `commit twice with the same bytes → 200 both times, one release; with different bytes → 409 already_committed`
  - `two drafts, newer committed first → older commit 409 stale_draft` (Review Focus 2)
  - `commit after expiresAt → 409 draft_expired` (age the row in SQL, as Phase 2.1 tests do); `expireDrafts marks it expired and empties its staging prefix`
  - `commit writes audit release.created with the release id`; `GET /:id returns the stored bytes unchanged (base64 round-trip equal)`
  - `a CI token of another project gets 404 on every release route`
- [ ] **Step 2:** `pnpm --filter @ota/server test -- releases` → FAIL.
- [ ] **Step 3:** Implement. Draft: lock `app_sequences` row `FOR UPDATE` (insert if absent), allocate, set `lastCreatedAt`. Commit order: status/expiry/idempotency → stale check (`exists committed release same app/platform/runtime with sequence > this`) → each file: if verified blob row exists skip, else `hashAndSize(stagingKey)` → compare → `copy` to `blobKey` → upsert `blobs` → key check → `verify` both → `checkDescription`/`checkRollback` → store, `status='committed'`, audit, then call `enqueuePatchJobs(tx, release)` from Task 9 (until Task 9 exists, define it in `server/src/patches/enqueue.ts` as a no-op returning 0 with a test-free stub; Task 9 replaces the body). Hashing runs before the DB write transaction is opened for the final update where possible; keep it inside `tenantTx` only for reads/writes.
- [ ] **Step 4:** Same → PASS; full server suite green.
- [ ] **Step 5: Commit** `feat(server): release draft and commit with signature checks`.

### Task 7: Deployments API

**Files:**
- Create: `server/src/deployments/deployments.service.ts`, `server/src/deployments/deployments.controller.ts`; register in `app.module.ts`
- Test: `server/test/deployments.test.ts`

**Interfaces:**
- Routes (base `v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel/deployments`):
  - `GET /` `@Requires('org.read', { envParam: 'env' })` → list.
  - `PUT /:platform/:runtime` `@Requires('env.act', { envParam: 'env' })` body `{ releaseId, rolloutPercent (int 0–100, default 100) }` → 200 deployment view `{ platform, runtimeVersion, currentReleaseId, previousReleaseId, rolloutPercent, paused, rolledBackAt, updatedAt }`.
  - `PATCH /:platform/:runtime` same permission, body `{ rolloutPercent?, paused? }` (at least one).
  - `POST /:platform/:runtime/rollback` same permission → 200 view.
- Produces: `findDeployment(tx, channelId, platform, runtime): Promise<DeploymentRow | null>` for Task 8.
- Rules (spec §6.3, §6.8.2): release must be committed, same app, platform and runtime (else 422 `release_not_deployable`); redeploying the current release only updates `rolloutPercent`; otherwise old current → `previousReleaseId`; clear `rolledBackAt`/`rollbackSequence` and `paused`. Refuse with 409 `superseded_by_rollback` when `release.sequence <= rollbackSequence`. Rollback with no current release → 409 `nothing_to_roll_back`; rollback sets `rolledBackAt = now()`, `rollbackSequence = current.sequence + 1`. Audits: `deployment.set`, `deployment.update`, `deployment.rollback` with before/after.

- [ ] **Step 1: Failing tests:** `deploy sets current and keeps the old one as previous`; `deploy refuses a draft, another app's release, another runtime or platform (422 release_not_deployable)`; `PATCH 50 then paused true round-trips`; `rollback then redeploying the same release → 409 superseded_by_rollback`; `rollback then a newer release deploys and clears rolledBackAt`; `rollback in staging does not block deploying that release to production`; `a developer may deploy to staging but gets 403 on production; admin may`; `a CI token with publish on staging only gets 403 on production`; `each change writes its audit row`.
- [ ] **Step 2:** `pnpm --filter @ota/server test -- deployments` → FAIL.
- [ ] **Step 3:** Implement; resolve the channel through the existing catalog helpers (`resolveApp` + environment + channel by name, 404 otherwise); lock the deployment row `FOR UPDATE`.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(server): channel deployments with rollout, pause and rollback`.

### Task 8: Device lookup

**Files:**
- Create: `server/src/deployments/lookup.ts`
- Test: `server/test/lookup.test.ts`

**Interfaces:**
- ```ts
  export type LookupResult =
    | { kind: 'none' }
    | { kind: 'release'; release: ReleaseRow }
    | { kind: 'rollback'; bytes: Buffer; signature: string; keyId: string; releaseId: string };
  export function rolloutBucket(deviceId: string, releaseId: string): number; // formula in Global Constraints
  export async function lookup(tx: Tx, input: { appId: string; environment: EnvName; channel: string; platform: 'android' | 'ios'; runtimeVersion: string; deviceId: string; currentReleaseId?: string }): Promise<LookupResult>;
  ```
  Callers (builds 3/5) open `tenantTx` for the app's org; `lookup` itself does no auth.
- Rules (§6.4, §6.8.3): no deployment → none; rolled back → rollback (current release's rollback bytes); paused or bucket ≥ percent → previous release if any else none; the device already runs the chosen release → none; chosen release's sequence lower than the device's current release (when `currentReleaseId` is a committed release of the same app/platform/runtime) → none.

- [ ] **Step 1: Failing tests:** `rolloutBucket is stable and matches a fixed vector` (compute one value in the test with `crypto` and the formula; assert 0 ≤ b < 100); `100% serves current; 0% serves previous`; `about half of 2000 device ids land in a 50% rollout (900–1100)`; `paused serves previous to devices not on current, none when no previous`; `rolled back serves the rollback bytes to every device, including currentReleaseId undefined`; `device already on the chosen release → none`; `chosen older than the device's current → none`; `a currentReleaseId from another runtime or another app is ignored, not an error` (Review Focus 4); `another platform's deployment is never used`.
- [ ] **Step 2:** `pnpm --filter @ota/server test -- lookup` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(server): device lookup`.

### Task 9: Patch worker

**Files:**
- Create: `server/drizzle/0006_patch_due_orgs.sql`
- Create: `server/src/patches/enqueue.ts` (replace stub), `server/src/patches/worker.ts`, `server/src/patches/patches.module.ts`; wire into `app.module.ts` behind `PATCH_WORKER=on` (default on in dev/start, off in tests); `server/README.md` note
- Test: `server/test/patches.test.ts`

**Interfaces:**
- `enqueuePatchJobs(tx: Tx, release: ReleaseRow): Promise<number>` — for the up-to-3 most recent earlier committed releases (same app/platform/runtime) whose launch sha differs, insert `(from, to)` jobs `on conflict do nothing`.
- `class PatchWorker { constructor(db: Db, store: BlobStore, opts?: { bsdiffPath?: string }); runOnce(now?: Date): Promise<'idle' | 'done' | 'dropped' | 'failed' | 'retry'>; start(intervalMs = 5000): void; stop(): Promise<void> }` — `runOnce` asks `patch_due_orgs(10)` which orgs have due jobs, then for the first org with work opens a transaction with `set local ota.org_id` and claims one job `for update skip locked`; all job reads and writes stay under RLS.
- SQL (migration `0006_patch_due_orgs.sql`, owner `ota_owner`, `EXECUTE` granted to `ota_app`): `patch_due_orgs(max int) returns setof uuid` — `select distinct org_id from patch_jobs where status = 'queued' and run_after <= now() limit max`, `SECURITY DEFINER`, `SET search_path = public`. It returns org ids only, never job data. Also returns orgs with expired drafts (`releases where status='draft' and expires_at <= now()`) so `expireDrafts` runs per org the same way.
- `findPatch(tx, orgId, fromSha, toSha): Promise<{ key: string; sha256: string; size: number } | null>`.
- `expireDrafts` from Task 6 is called by the worker loop every tick.

- [ ] **Step 1: Failing tests:** `committing a third release enqueues two jobs, a fifth enqueues three (only 3 most recent)`; `runOnce produces a patch that bspatch turns into the target bytes exactly`; `a patch ≥ 70% of target is dropped (status dropped, no patches row)` (use random-bytes targets); `a missing source blob fails the job, retried with runAfter backoff, failed after 3 attempts with lastError`; `two workers running runOnce concurrently never process the same job` (Promise.all on two instances, assert one patch row, job done once); `findPatch returns the stored patch and null for an unknown pair`; `runOnce expires a draft past expiresAt`.
- [ ] **Step 2:** `pnpm --filter @ota/server test -- patches` → FAIL.
- [ ] **Step 3:** Implement. Add `patch_due_orgs` to `DEFINER_ALLOWLIST` in `server/test/db-guard.test.ts` (and its test of definer behaviour in `db-definer.test.ts`: `patch_due_orgs returns only org ids with due work, callable by ota_app`). Running `bsdiff`: `execFile` on temp files under `os.tmpdir()`, deleted after. Backoff: `runAfter = now + 30 s × 2^(attempts−1)`.
- [ ] **Step 4:** Same → PASS; full suite green.
- [ ] **Step 5: Commit** `feat(server): bsdiff patch worker`.

### Task 10: Isolation suite, permissions matrix, OpenAPI, docs

**Files:**
- Modify: `server/test/helpers/world.ts` (add `'PUT'` to `RouteCase.method`; add every new route with `prepare`/`restore` so allowed calls leave the world as found), `server/test/isolation.test.ts`, `server/test/matrix.test.ts` only if their route lists aren't driven by `ROUTES`, `server/test/openapi.test.ts`
- Modify: `server/README.md` (release pipeline section: env vars, worker, "Manual smoke: done by a person 2026-12-25" replacing "Still open: a run by a person"), `docs/ROADMAP.md` (build 2 line: "signed manifests with a sequence number (no expiry: keys are customer-held), local SeaweedFS delivery (hosting chosen at beta operations)"; Phase 2.1 status → merged in PR #6; Phase 2.2 status line)

- [ ] **Step 1: Failing test:** extending `ROUTES` makes `isolation.test.ts` and `matrix.test.ts` run the new routes; the route-discovery test (every registered route has a `RouteCase`) fails until all are listed. Run `pnpm --filter @ota/server test -- isolation matrix openapi` → FAIL listing the missing routes.
- [ ] **Step 2:** Add the cases (deploy routes use `env` for production and staging variants; release routes `permission: 'release.create'`/`'org.read'`).
- [ ] **Step 3:** Same command → PASS: org B gets 404 on every A route with every credential; every route × role × credential matches `decide()`.
- [ ] **Step 4:** Full check: `pnpm lint && pnpm typecheck && npx turbo run test --force && pnpm build` → exit 0; `git diff --stat main..HEAD -- poc cli sdk` is empty.
- [ ] **Step 5: Commit** `test(server): isolation and matrix cover the release pipeline; docs`.
