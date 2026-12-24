# POC 4: One Release Model, Two Device Protocols, Pluggable CLI — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Postgres release model (+ SeaweedFS blobs) served to the stock Expo client and to POC 2's engine through two protocol facades, published by a framework-agnostic CLI whose adapters are plug-ins — proven with one release row read by both facades, two real apps on the Android emulator, and a third adapter added with an empty diff over the CLI core and backend.

**Architecture:**

- `poc/adapter-api` is the contract: types, file helpers, the artifact-set rules, and a conformance check. Both the CLI core and the backend use the rules from it.
- `poc/release-api` is a Fastify backend with five modules: `db`, `storage`, `admin`, `facade-native` and `facade-expo`. The facades read only the release model.
- `poc/ota-cli` loads one adapter per project config, by path or by package name, and never names a framework.
- The adapters (`adapter-expo`, `adapter-react-native`, and later `adapter-web`) each turn build output into an `ArtifactSet`.

**Tech Stack:** Node 24 + TypeScript (type stripping), Fastify, `pg`, `@aws-sdk/client-s3`, Vitest, commander. Postgres 17 + SeaweedFS from `infra/docker-compose.yml`. POC 1's RSA key and certificate, and POC 2's Ed25519 key. Android emulator (API 37, `Medium_Phone`).

**Spec:** `docs/superpowers/specs/2026-12-24-poc-4-release-model-design.md`

## Global Constraints

- **Location and scope:**
  - All new code lives under `poc/`, as throwaway code.
  - `server/` (NestJS), `cli/`, `sdk/`, POC 2's engine and the stock `expo-updates` client stay **unchanged**.
- **The model:**
  - **No framework fields in tables or core:** only `apps`, `releases`, `artifacts` and `deployments`. Framework extras go in `releases.metadata` (jsonb, opaque to the backend). Only a facade may read a metadata key, for example `metadata.expoClient`.
  - **`runtime_id`:** compared for equality only, never parsed.
  - **`platform`:** the closed device list `android | ios` in the CLI core and the backend. Adapters add frameworks, not platforms.
  - **Artifacts:** roles are `launch | asset`, with exactly one `launch` per release. Paths are safe relative paths (segments matching `[A-Za-z0-9._-]+`, joined by `/`, no `..`). `sha256` is lowercase hex. Bytes are stored in SeaweedFS bucket `ota-artifacts` at key `blobs/<sha256>`.
  - **Channel:** only `production`.
  - **Publishing** points the deployment at the new release and clears any rollback.
  - **Rollback** sets `rolled_back_to_embedded_at` on the deployment.
- **Routes** (the native ones end in `/api/...`, because the unchanged engine appends `/api/manifest`, `/api/assets?runtimeVersion&updateId&platform&path` and `/api/poc/fault`):
  - `GET /expo/v1/:app/manifest`, `GET /expo/v1/:app/assets`
  - `GET /native/v1/:app/api/manifest`, `GET /native/v1/:app/api/assets`, `GET /native/v1/:app/api/poc/fault` → `{ "point": null }`
  - Admin (bearer `OTA_ADMIN_TOKEN`): `PUT /admin/blobs/:sha256`, `HEAD /admin/blobs/:sha256`, `POST /admin/apps/:app/releases`, `POST /admin/apps/:app/rollback`
- **Port and infra:**
  - Server port **4300** (4100 and 4200 stay free for POC 1 and POC 2).
  - Postgres: `postgres://ota:ota@127.0.0.1:${OTA_PG_PORT:-5432}/ota`.
  - S3: `http://127.0.0.1:${OTA_S3_PORT:-8333}`, access key `otaadmin` (secret from `infra/s3-config.json`), path-style.
- **Keys:**
  - The Expo facade signs with POC 1's RSA key (`poc/expo-server/keys/private-key.pem`, `keyid` `main`, `rsa-v1_5-sha256`).
  - The native facade signs with POC 2's Ed25519 key (`poc/rn-server/keys/private-key.pem`, `keyId` `main`).
  - Private keys stay git-ignored. In CI, tests generate throwaway keys.
- **Expo update IDs:** the release UUID is the Expo update ID.
- **Expo asset fields:** an asset's `fileExtension` comes from the artifact path's extension, and its `key` is the artifact's hex SHA-256.
- **Database tests:**
  - They run in CI against real Postgres and SeaweedFS: the CI TypeScript job starts compose **before** `pnpm test`.
  - Locally, the database helper fails with "start infra: docker compose -f infra/docker-compose.yml up -d --wait" when it can't connect. No silent skips.
- **Devices:** only the Android emulator, one app at a time.
- **Pass:**
  - one release row served correctly by both facades;
  - both apps update and roll back from port 4300;
  - all tests green;
  - `git diff --stat <before>..<after> -- poc/ota-cli/src poc/release-api/src` empty for the `adapter-web` commit.

## Review Focus

1. **Path traversal and unlisted files on asset routes:** a request for a path, hash or update that isn't an artifact of that release gets 404 and never reads storage outside `blobs/`. Tested in Tasks 4 and 5.
2. **Stale or wrong deployment:**
   - A device on runtime `poc-2` must never receive a release published for runtime `poc-3`, or a release for the other platform.
   - Publishing for one platform must not move the other platform's deployment.
   - Tested in Task 2.
3. **Blob missing or hash mismatch at publish:** `POST releases` naming a blob that was never uploaded gets 400. Uploading bytes whose SHA-256 differs from the URL also gets 400, and nothing is stored. Tested in Task 3.
4. **The device already runs the current release:** the native facade answers 204 and the Expo facade `noUpdateAvailable`. Comparing `expo-current-update-id` must ignore case. Tested in Tasks 4 and 5.
5. **Adapter loading failures:** a config naming a missing adapter, an adapter whose `apiVersion` isn't `1`, or an adapter returning a set that breaks the rules must fail with a clear message and upload nothing. Tested in Task 6.

---

### Task 1: `poc/adapter-api` — the contract, rules and conformance check

**Files:**

- Create:
  - `poc/adapter-api/package.json` (name `@ota/poc-adapter-api`, type module, scripts `test`/`lint`/`typecheck` as in `poc/measure`)
  - `tsconfig.json`, `vitest.config.ts`, `src/index.ts`, `src/files.ts`, `src/rules.ts`, `src/conformance.ts`
- Modify: `pnpm-workspace.yaml`, adding the new package
- Test: `poc/adapter-api/test/rules.test.ts`, `test/files.test.ts`

**Interfaces:**

- Produces (all exported from `src/index.ts`):

  ```ts
  export const ADAPTER_API_VERSION = 1;
  export type Platform = 'android' | 'ios';
  export const PLATFORMS: readonly Platform[];
  export type ArtifactRole = 'launch' | 'asset';
  export interface ArtifactFile {
    role: ArtifactRole;
    path: string;
    sha256: string;
    size: number;
    contentType: string;
    localPath: string;
  }
  export interface ArtifactSet {
    platform: Platform;
    runtimeId: string;
    files: ArtifactFile[];
    metadata: Record<string, unknown>;
  }
  export type ReleaseRequest = Omit<ArtifactSet, 'files'> & {
    adapterId: string;
    files: Omit<ArtifactFile, 'localPath'>[];
  };
  export interface AdapterContext {
    projectDir: string;
    options: Record<string, unknown>;
    log(msg: string): void;
  }
  export interface FrameworkAdapter {
    descriptor: { id: string; apiVersion: number };
    resolveRuntimeId(ctx: AdapterContext, platform: Platform): Promise<string>;
    build(ctx: AdapterContext, platform: Platform): Promise<ArtifactSet>;
  }
  export function isSafePath(p: string): boolean;
  export function contentTypeFor(path: string): string; // POC 1's table: js/hbc→application/javascript, png, jpg/jpeg, gif, webp, svg, ttf, otf, json, html→text/html, css→text/css; else application/octet-stream
  export function describeFile(
    localPath: string,
    path: string,
    role: ArtifactRole,
    contentType?: string,
  ): Promise<ArtifactFile>;
  export function checkArtifactSet(set: {
    platform: string;
    runtimeId: string;
    files: { role: string; path: string; sha256: string; size: number }[];
  }): string[]; // [] = valid
  export function toReleaseRequest(set: ArtifactSet, adapterId: string): ReleaseRequest;
  export function assertConformant(
    adapter: FrameworkAdapter,
    ctx: AdapterContext,
    platform: Platform,
  ): Promise<ArtifactSet>; // throws listing every problem
  ```

- [ ] **Step 1: Write the failing tests**
  - `rules.test.ts`:
    - `checkArtifactSet` returns `[]` for a set with one launch file and one asset.
    - It returns a message containing `exactly one launch` for zero launches and for two launches.
    - It returns `unsafe path` for `../x`, `/abs`, `a//b` and `a/../b`.
    - It returns `platform` for `web`, `runtimeId` for `''`, and `sha256` for an uppercase or 63-character hash.
    - It returns `duplicate path` for two files with the same path.
  - `files.test.ts`:
    - `describeFile` of a temp file holding `"hello"` gives `sha256 === '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'` and `size === 5`.
    - `contentTypeFor('a.hbc') === 'application/javascript'`, `contentTypeFor('x.html') === 'text/html'`, `contentTypeFor('noext') === 'application/octet-stream'`.
    - `assertConformant` on an inline fake adapter whose `build` returns two launches throws with `exactly one launch`.
    - `assertConformant` on a fake adapter whose file's `localPath` bytes don't match its `sha256` throws with `sha256 mismatch`.

- [ ] **Step 2: Run and verify RED**

Run: `pnpm --filter @ota/poc-adapter-api test`
Expected: FAIL (modules don't exist).

- [ ] **Step 3: Implement** `src/files.ts`, `src/rules.ts`, `src/conformance.ts` and `src/index.ts` with the signatures above.
  - `assertConformant` runs `build`, then `checkArtifactSet`, then re-hashes each `localPath` and compares size and SHA-256, then checks `runtimeId === await resolveRuntimeId(ctx, platform)`.

- [ ] **Step 4: Run and verify GREEN, plus typecheck and lint.**

- [ ] **Step 5: Commit** `feat(poc-4): adapter-api contract, artifact-set rules, conformance check`

### Task 2: `poc/release-api` — database model and blob storage

**Files:**

- Create:
  - `poc/release-api/package.json` (`@ota/poc-release-api`; deps `fastify`, `pg`, `@aws-sdk/client-s3`, `@ota/poc-adapter-api` workspace)
  - `tsconfig.json`, `vitest.config.ts`
  - `src/schema.sql`, `src/db.ts`, `src/storage.ts`, `src/config.ts`
  - `test/helpers.ts` (`requireInfra()`, `freshApp()` giving a unique app id per test, `putBlob()`)
- Modify:
  - `pnpm-workspace.yaml`
  - `.github/workflows/ci.yml`: move "Start local infrastructure" (compose up `--wait`) to right after `pnpm install`, before `pnpm lint`. Keep the static checks and health check steps where they make sense.
- Test: `poc/release-api/test/db.test.ts`, `test/storage.test.ts`

**Interfaces:**

- Consumes: `checkArtifactSet`, `ReleaseRequest`, `Platform` from Task 1.
- Produces:

  ```ts
  // config.ts
  export interface Config {
    port: number;
    databaseUrl: string;
    s3: { endpoint: string; accessKeyId: string; secretAccessKey: string; bucket: string };
    adminToken: string;
    publicBaseUrl: string;
    expoPrivateKeyPem?: string;
    nativePrivateKeyPem?: string;
  }
  export function loadConfig(env: NodeJS.ProcessEnv): Config;
  // db.ts
  export interface Release {
    id: string;
    appId: string;
    platform: Platform;
    runtimeId: string;
    adapterId: string;
    createdAt: Date;
    metadata: Record<string, unknown>;
    artifacts: {
      role: 'launch' | 'asset';
      path: string;
      sha256: string;
      size: number;
      contentType: string;
    }[];
  }
  export type Deployment =
    { kind: 'none' } | { kind: 'release'; release: Release } | { kind: 'rolledBack'; at: Date };
  export class Db {
    static connect(url: string): Promise<Db>; // runs schema.sql (CREATE TABLE IF NOT EXISTS ...)
    ensureApp(appId: string): Promise<void>;
    publish(appId: string, req: ReleaseRequest): Promise<Release>; // one transaction: insert release + artifacts, upsert deployment(release_id, rolled_back_to_embedded_at = null)
    rollback(appId: string, platform: Platform, runtimeId: string): Promise<Date>;
    deployment(appId: string, platform: Platform, runtimeId: string): Promise<Deployment>;
    release(appId: string, releaseId: string): Promise<Release | null>;
    close(): Promise<void>;
  }
  // storage.ts
  export class Blobs {
    constructor(cfg: Config['s3']);
    has(sha256: string): Promise<boolean>;
    put(sha256: string, bytes: Buffer): Promise<void>; // throws HashMismatch if sha256(bytes) !== sha256
    get(sha256: string, range?: { start: number }): Promise<{ body: Buffer; total: number }>;
  }
  export class HashMismatch extends Error {}
  ```

- [ ] **Step 1: Write the failing tests** (they need `docker compose up`; `requireInfra()` throws the start-infra message from Global Constraints when it can't connect)
  - `db.test.ts`:
    - **Publish then read:** `publish` then `deployment` returns `kind: 'release'` with the same artifacts.
    - **Platform isolation:** publishing for `android` leaves `ios` as `kind: 'none'`.
    - **Runtime isolation:** publishing for runtime `poc-3` leaves `poc-2` unchanged (Review Focus 2).
    - **Rollback:** `rollback` gives `kind: 'rolledBack'`; a later `publish` gives `kind: 'release'` again.
    - **Invalid sets are rejected:** `publish` with an invalid set (two launches) rejects with the `checkArtifactSet` message and inserts nothing.
    - **App scoping:** `release(appId, id)` returns null for another app's release id.
  - `storage.test.ts`:
    - **Round trip:** `put` then `get` round-trips bytes.
    - **Range:** `get(sha, { start: 3 })` returns bytes from offset 3 with `total` equal to the full size.
    - **Hash mismatch:** `put` with a wrong hash throws `HashMismatch` and `has` stays false (Review Focus 3).
    - **Missing blob:** `has` on an unknown hash is false.

- [ ] **Step 2: Run and verify RED** (with infra up). Expected: modules missing.

- [ ] **Step 3: Implement** `schema.sql` (DDL per the spec's model, plus `check (role in ('launch','asset'))`), `db.ts`, `storage.ts` and `config.ts`.
  - The S3 client uses `forcePathStyle: true`.
  - Defaults are those in Global Constraints. `OTA_ADMIN_TOKEN` defaults to `dev-token`, and `OTA_PUBLIC_BASE_URL` to `http://10.0.2.2:4300`.

- [ ] **Step 4: Run and verify GREEN, plus typecheck and lint.** Also run the root `pnpm test` to confirm the other packages still pass.

- [ ] **Step 5: Commit** `feat(poc-4): release-api model in Postgres and blobs in SeaweedFS; CI starts infra before tests`

### Task 3: Admin routes (CLI → backend)

**Files:**

- Create: `poc/release-api/src/app.ts` (`buildApp(deps)`), `src/admin.ts`, `src/main.ts` (listens on `config.port`)
- Test: `poc/release-api/test/admin.test.ts`

**Interfaces:**

- Consumes: `Db`, `Blobs`, `Config` (Task 2), `checkArtifactSet` (Task 1).
- Produces:
  - `buildApp(deps: { db: Db; blobs: Blobs; config: Config }): FastifyInstance`, with routes registered by `registerAdmin(app, deps)`, `registerNative(app, deps)` and `registerExpo(app, deps)`. Tasks 4 and 5 add the last two.
  - `test/helpers.ts` gains `startApp(): Promise<{ app, url, deps }>`, listening on a random port, with throwaway keys generated per test run: an Ed25519 pair from `crypto.generateKeyPairSync('ed25519')`, and an RSA key plus self-signed certificate from `openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=test -days 1` into a temp dir. `openssl` exists on macOS and on the Ubuntu runner.

- [ ] **Step 1: Write the failing tests** in `admin.test.ts`:
  - **Auth:** no `Authorization: Bearer dev-token` → 401 on all four routes.
  - **Upload:** `PUT /admin/blobs/<sha>` with the right bytes → 204, and `HEAD` → 200. Wrong bytes → 400 `sha256 mismatch` (Review Focus 3).
  - **Publish:** `POST /admin/apps/demo/releases` with a valid `ReleaseRequest` → 201 `{ id }`. It creates app `demo` if missing.
  - **Missing blob:** a request naming an un-uploaded sha256 → 400 containing `missing blob` (Review Focus 3).
  - **Invalid set:** → 400 with the rule messages.
  - **Rollback:** `POST /admin/apps/demo/rollback` `{ platform: 'android', runtimeId: 'poc-2' }` → 200 `{ rolledBackAt }`.

- [ ] **Step 2: RED.**

- [ ] **Step 3: Implement** `admin.ts`, `app.ts` and `main.ts`.
  - `main.ts` reads the keys from `OTA_EXPO_PRIVATE_KEY_FILE` (default `poc/expo-server/keys/private-key.pem`) and `OTA_NATIVE_PRIVATE_KEY_FILE` (default `poc/rn-server/keys/private-key.pem`).

- [ ] **Step 4: GREEN, plus typecheck and lint.**

- [ ] **Step 5: Commit** `feat(poc-4): admin API for blobs, releases and rollback`

### Task 4: Native facade (`native-v1`, POC 2 parity)

**Files:**

- Create: `poc/release-api/src/facade-native.ts`
- Test: `poc/release-api/test/native.test.ts`

**Interfaces:**

- Consumes: `Db.deployment`, `Db.release`, `Blobs.get` (Task 2). Uses POC 2's envelope and manifest shapes (`poc/rn-server/src/types.ts`: `Manifest`, `Envelope`), re-declared locally. It doesn't import `poc/rn-server`.
- Produces: `registerNative(app, deps)`.
  - `GET /native/v1/:app/api/manifest?platform&runtimeVersion&currentUpdateId`:
    - 400 if the platform or runtimeVersion is missing or invalid (same message as POC 2).
    - With a rollback: `{ kind: 'directive', payload: b64(JSON {type:'rollBackToEmbedded', createdAt}), signature, keyId: 'main' }`.
    - With no release, or `release.id === currentUpdateId`: 204.
    - Otherwise: `{ kind: 'update', payload: b64(JSON manifest), signature, keyId: 'main' }`, where the manifest is `{ id, createdAt, runtimeVersion, platform, launchAsset: {path, sha256, size}, assets: [...] }`.
    - The signature is POC 2's `signBytes` (Ed25519 over the payload bytes, base64).
  - `GET /native/v1/:app/api/assets?runtimeVersion&updateId&platform&path`: the file must be an artifact of that release, on that platform and runtime, or 404 (Review Focus 1). Supports `Range: bytes=N-` with 206 and `content-range`, and 416 past the end, as POC 2 did.
  - `GET /native/v1/:app/api/poc/fault` → `{ point: null }`.

- [ ] **Step 1: Write the failing tests** in `native.test.ts`, publishing through `Db.publish` with small blobs:
  - **Update:** the manifest request returns `kind: 'update'`. Its signature verifies with `crypto.verify(null, payload, publicKey, sig)`, and the payload's `launchAsset.sha256` equals the uploaded hash.
  - **Already current:** `currentUpdateId` equal to the release id → 204 (Review Focus 4).
  - **Rollback:** a `kind: 'directive'` whose payload type is `rollBackToEmbedded` and whose signature verifies.
  - **Isolation:** runtime `poc-3` → 204 when only `poc-2` has a release. Platform `ios` → 204 when only `android` has one.
  - **Bad input:** platform `web` → 400.
  - **Assets:** full bytes match; `Range: bytes=2-` → 206 with the remaining bytes and `content-range: bytes 2-<n-1>/<n>`.
  - **Asset errors:** start ≥ size → 416; `path=../x`, an unlisted path, or another release's id → 404 (Review Focus 1).
  - **Fault route:** `/api/poc/fault` → `{ point: null }`.
  - **Shared vectors:** POC 2's vector check. For a release built from `sdk/test-vectors/manifests.json`'s first `update` case values, the payload parses to an object with the same keys and types as that vector's payload.

- [ ] **Step 2: RED.**
- [ ] **Step 3: Implement** `facade-native.ts`.
- [ ] **Step 4: GREEN, plus typecheck and lint.**
- [ ] **Step 5: Commit** `feat(poc-4): native-v1 facade from the release model`

### Task 5: Expo facade (`expo-updates-v1`, POC 1 parity) and the one-record test

**Files:**

- Create: `poc/release-api/src/facade-expo.ts`, `src/multipart.ts` (port of POC 1's `encodeMultipart`)
- Test: `poc/release-api/test/expo.test.ts`, `test/one-record.test.ts`

**Interfaces:**

- Consumes: Task 2's `Db` and `Blobs`. Ports POC 1's `signBody`, `signatureHeader` and `encodeMultipart` behaviour; it doesn't import `poc/expo-server`.
- Produces: `registerExpo(app, deps)`.
  - `GET /expo/v1/:app/manifest` takes headers `expo-platform`, `expo-runtime-version`, `expo-current-update-id` and `expo-expect-signature`. Its answers match POC 1's `app.ts` for full updates:
    - 400 for a bad platform or a missing runtime.
    - A `rollBackToEmbedded` directive `{ type, parameters: { commitTime: rolledBackAt ISO } }`.
    - `noUpdateAvailable` when there's no release, or when `expo-current-update-id` (case ignored) equals the release id.
    - Otherwise parts `manifest` + `extensions`.
  - **The manifest** is `{ id: release.id, createdAt, runtimeVersion, launchAsset, assets, metadata: {}, extra: { expoClient: release.metadata.expoClient ?? {} } }`.
    - Each asset is `{ hash: base64url(sha256 bytes from hex), key: <hex sha256>, contentType, fileExtension: '.'+ext(path) when the path has one, url }`.
    - `url = ${publicBaseUrl}/expo/v1/:app/assets?runtimeVersion=…&updateId=…&platform=…&asset=<path>`.
    - The launch asset has no `fileExtension`.
  - **Signing:** an RSA `expo-signature: sig=":<b64>:", keyid="main"` header on JSON parts, when signing is requested and a key is configured. If signing is requested with no key → 500 (as POC 1).
  - `GET /expo/v1/:app/assets?runtimeVersion&updateId&platform&asset`: listed artifacts only, else 404 (Review Focus 1). Full body with the artifact's `content-type`.

- [ ] **Step 1: Write the failing tests**
  - `expo.test.ts`:
    - **Response type:** a manifest response with `content-type` `multipart/mixed; boundary=…`. Parse the parts with a small parser in the test.
    - **Hashes:** the manifest part's `launchAsset.hash` is the Base64URL of the uploaded bytes' SHA-256.
    - **Signature:** the `expo-signature` verifies with `crypto.verify('sha256', body, certPublicKey, sig)`.
    - **Already current:** `expo-current-update-id` given in UPPERCASE of the release id → `noUpdateAvailable` (Review Focus 4).
    - **Rollback:** → a `rollBackToEmbedded` directive with `commitTime` equal to the rollback time.
    - **Expo config:** a release whose metadata lacks `expoClient` → `extra.expoClient` is `{}`.
    - **Assets:** an asset path `assets/abc.png` gives `fileExtension: '.png'`, and its URL downloads the bytes. An unlisted asset → 404.
  - `one-record.test.ts` (the roadmap criterion):
    - Publish **one** release (a launch file plus one PNG asset) with `metadata.expoClient = { name: 'x' }`.
    - The Expo manifest for it verifies (RSA) and lists Base64URL hashes of the same bytes.
    - The native manifest for it verifies (Ed25519) and lists hex hashes of the same bytes.
    - Both carry the same release id.
    - Both facades' asset routes return byte-identical bodies for every file.

- [ ] **Step 2: RED.**
- [ ] **Step 3: Implement** `facade-expo.ts` and `multipart.ts`.
- [ ] **Step 4: GREEN, plus typecheck and lint.**
- [ ] **Step 5: Commit** `feat(poc-4): expo-updates-v1 facade from the release model; one record served by both facades`

### Task 6: `poc/ota-cli` — the core that knows no framework

**Files:**

- Create:
  - `poc/ota-cli/package.json` (`@ota/poc-ota-cli`, bin `ota-poc` → `src/main.ts`, deps `commander`, `@ota/poc-adapter-api`)
  - `src/main.ts`, `src/config.ts`, `src/load-adapter.ts`, `src/release.ts`, `src/http.ts`
- Test: `poc/ota-cli/test/cli.test.ts`, `test/fixtures/fake-adapter/index.ts`

**Interfaces:**

- Consumes: Task 1's contract. Talks to Task 3's admin routes over HTTP.
- Produces:
  - **Config file** (JSON), given with `--config <file>`:
    `{ "server": "http://127.0.0.1:4300", "app": "rn-demo", "projectDir": "../../examples/rn-app", "adapter": "../adapter-react-native/src/index.ts", "options": {} }`
    - `projectDir` and a path-style `adapter` (starting with `.` or `/`) are resolved relative to the config file.
    - Otherwise `adapter` is a package name, resolved from `projectDir` with `createRequire`.
    - The token comes from env `OTA_ADMIN_TOKEN` (default `dev-token`).
  - **Adapter module:** `export default adapter` (a `FrameworkAdapter`).
  - **Library functions:**
    - `loadAdapter(spec: string, baseDir: string, projectDir: string): Promise<FrameworkAdapter>` throws `adapter not found: <spec>`, or `adapter <id> uses api v<n>, this CLI supports v1`.
    - `release(cfg: LoadedConfig, platform: Platform, opts?: { log }): Promise<{ id: string; uploaded: number; skipped: number }>` does: build → `checkArtifactSet` → for each file `HEAD` blob, `PUT` if missing → `POST` release.
    - `rollback(cfg, platform)` uses `adapter.resolveRuntimeId`.
  - **Commands:** `ota-poc release --config <f> --platform <p>` prints the release id. `ota-poc rollback --config <f> --platform <p>`.

- [ ] **Step 1: Write the failing tests** in `cli.test.ts`, against an in-process release-api from Task 3's `startApp`:
  - **Release:** the fake adapter (a fixture under `test/fixtures/fake-adapter`, path-style) releases. The returned id appears through the native manifest route, and the blobs were uploaded.
  - **Dedup:** a second identical release reports `skipped === files.length`.
  - **Missing adapter:** a config naming `./nope.ts` → error `adapter not found` and nothing posted (Review Focus 5).
  - **Wrong API version:** a fake adapter with `apiVersion: 2` → the `uses api v2` error (Review Focus 5).
  - **Bad set:** a fake adapter returning two launches → an error listing `exactly one launch`, and no blob uploaded (Review Focus 5).
  - **Rollback:** makes the native manifest return the directive.
  - **Core is framework-free:** no file under `poc/ota-cli/src` matches `/\b(expo|react-native|hermes|web)\b/i`. Implement as a test that reads every file under `src/`.

- [ ] **Step 2: RED.**
- [ ] **Step 3: Implement** with the signatures above.
- [ ] **Step 4: GREEN, plus typecheck and lint.**
- [ ] **Step 5: Commit** `feat(poc-4): ota-cli core with adapter plug-ins`

### Task 7: `adapter-expo` and `adapter-react-native`

**Files:**

- Create:
  - `poc/adapter-expo/{package.json,src/index.ts,src/map-export.ts,test/adapter.test.ts,test/fixtures/export/…}`
  - `poc/adapter-react-native/{package.json,src/index.ts,src/map-bundle.ts,test/adapter.test.ts,test/fixtures/{bundle,project}/…}`
- Modify: `pnpm-workspace.yaml`

**Interfaces:**

- Consumes: Task 1.
- Produces, each with `export default adapter` (`FrameworkAdapter`):
  - **`adapter-expo`** (`descriptor.id = 'expo'`):
    - **Runtime ID:** `resolveRuntimeId` reads `runtimeVersion` (a string) from `npx expo config --json --type public` in `projectDir`, or from `options.expoConfigFile` (a JSON file) when given.
    - **Build:** `build` runs `npx expo export --platform <p> --output-dir <tmp>`, unless `options.exportDir` is given. It then calls `mapExport(exportDir, expoConfig, platform): Promise<ArtifactSet>`. The export's environment inherits `process.env`, so the app sees `OTA_POC_HOST`.
    - **Mapping:** the launch file is `fileMetadata[platform].bundle` (path kept). Each `fileMetadata[platform].assets[i]` gets the artifact path `assets/<basename>.<ext>`, reads from `exportDir/<asset.path>`, and takes its content type from the ext.
    - **Metadata:** `metadata = { expoClient: expoConfig }`.
  - **`adapter-react-native`** (`descriptor.id = 'react-native'`):
    - **Runtime ID:** android reads `dev.ota.runtimeVersion` meta-data from `android/app/src/main/AndroidManifest.xml`; ios reads `OTARuntimeVersion` from `ios/*/Info.plist`.
    - **Build:** runs the steps of `poc/rn-server/scripts/publish.sh` without its label rewrite: `npx react-native bundle --platform <p> --dev false --minify false --entry-file index.js --bundle-output <tmp>/bundle.js --assets-dest <out>`, then the app's own `hermesc -emit-binary -O -out <out>/<index.android.bundle|main.jsbundle>` (resolved as `publish.sh` does). It skips all this when `options.bundleDir` is given.
    - **Mapping:** `mapBundle(outDir, platform, runtimeId): Promise<ArtifactSet>`. Launch is `index.android.bundle` / `main.jsbundle`; every other file is an asset; metadata is `{}`.

- [ ] **Step 1: Write the failing tests**
  - Each adapter's `adapter.test.ts`:
    - calls `assertConformant(adapter, { projectDir: fixtureProject, options: { exportDir | bundleDir: fixture, ... } }, 'android')` and then `'ios'`;
    - checks the launch path;
    - checks that the asset paths carry extensions (expo);
    - checks that `metadata.expoClient.runtimeVersion === 'poc-1'` (expo fixture config).
  - The RN fixture project holds only an `android/app/src/main/AndroidManifest.xml` with `dev.ota.runtimeVersion = poc-2` and an `ios/X/Info.plist` with `OTARuntimeVersion = poc-2`.
  - The fixture export/bundle trees are tiny: a few bytes of fake `.hbc` and a 1-pixel PNG. The expo fixture includes a `metadata.json` shaped like POC 1's `ExportMetadata`.

- [ ] **Step 2: RED.**
- [ ] **Step 3: Implement** both adapters.
- [ ] **Step 4: GREEN.** Also a local-only smoke of the real build path, logged to the ledger rather than tested:
  - `node poc/ota-cli/src/main.ts release --config poc/release-api/demo/rn-demo.ota.json --platform android` against a running release-api must print an id.
  - The same with `expo-demo.ota.json` (`OTA_POC_HOST=10.0.2.2`).
- [ ] **Step 5: Commit** `feat(poc-4): expo and react-native adapters` (including the demo configs `poc/release-api/demo/{rn-demo,expo-demo}.ota.json`)

### Task 8: Device runs on the Android emulator

**Files:**

- Create: `poc/release-api/demo/device-run.sh`, `docs/research/poc/poc-4-results.csv`, `docs/research/poc/poc-4-evidence/`
- Modify: `poc/expo-apps/sdk-58/app.config.ts`. `updates.url` becomes `process.env.OTA_POC_UPDATE_URL ?? \`http://${host}:4100/api/manifest\``, so POC 1 behaviour is unchanged by default.

**Interfaces:**

- Consumes: Tasks 3–7. The server runs with `node poc/release-api/src/main.ts` on 4300, with `OTA_PUBLIC_BASE_URL=http://10.0.2.2:4300`.

- [ ] **Step 1: Build both apps once (release builds, x86_64), one at a time.**
  - **Expo:** `OTA_POC_HOST=10.0.2.2 OTA_POC_UPDATE_URL=http://10.0.2.2:4300/expo/v1/expo-demo/manifest npx expo run:android --variant release`, in `poc/expo-apps/sdk-58`.
  - **React Native:** `./gradlew assembleRelease -PreactNativeArchitectures=x86_64 -PotaServerUrl=http://10.0.2.2:4300/native/v1/rn-demo`, in `examples/rn-app/android`.
  - Expected: both APKs built, and each launches showing its embedded bundle.
- [ ] **Step 2: Experiments per app, scripted in `device-run.sh <expo|rn>`.** The script edits a visible label in the app's source before releasing (as POC 1 and POC 2 did) and restores it afterwards.
  - D1: **release + install.** `ota-poc release` → cold start twice → the new label renders.
  - D2: **rollback.** `ota-poc rollback` → cold start twice → the embedded label renders.
  - D3: **re-release after rollback.** A new release → the new label renders again.
  - Evidence: screenshots and logcat (`expo-updates` lines for Expo, `OTA_` lines for the RN engine), plus the release-api's request log. One CSV row per app × experiment: `app,experiment,result,evidence`.
  - Expected: 6/6 PASS.
- [ ] **Step 3:** Stop the emulator and the server you started. **Commit** `test(poc-4): device runs for expo and react-native from one backend` with the evidence.

### Task 9: `adapter-web` and the extensibility proof

**Files:**

- Create: `poc/adapter-web/{package.json,src/index.ts,test/adapter.test.ts,test/fixtures/site/{index.html,app.js,logo.png}}`, `poc/release-api/demo/web-demo.ota.json`
- Modify: `pnpm-workspace.yaml`, `pnpm-lock.yaml` (**only** these, and the new files)

**Interfaces:**

- Consumes: Task 1, and Task 6's CLI as is.
- Produces:
  - `adapter-web` (`descriptor.id = 'web'`): `build` walks `projectDir` (or `options.siteDir`). `index.html` becomes `launch`, everything else `asset`.
  - `resolveRuntimeId` returns `options.runtimeId`, and throws if it's missing.

- [ ] **Step 0: Record BEFORE** = `git rev-parse HEAD`.
- [ ] **Step 1: Write the failing test** in `adapter.test.ts`:
  - `assertConformant` on the fixture site for android passes.
  - Through the CLI's `release()` against an in-process release-api, then `GET /native/v1/web-demo/api/manifest?platform=android&runtimeVersion=web-1`:
    - returns `kind: 'update'`;
    - its Ed25519 signature verifies;
    - it lists `index.html` as the launch file;
    - each listed file downloads with a matching SHA-256.
- [ ] **Step 2: RED. Step 3: Implement. Step 4: GREEN.**
- [ ] **Step 5: Commit** `feat(poc-4): adapter-web, added without touching the CLI core or the backend`, then run:
  - `git diff --stat BEFORE..HEAD -- poc/ota-cli/src poc/release-api/src`. Expected: **empty output**. Save the command and its output to `docs/research/poc/poc-4-evidence/extensibility-diff.log`, together with `git diff --stat BEFORE..HEAD`, which lists only the new package, the demo config, `pnpm-workspace.yaml` and `pnpm-lock.yaml`.
  - Commit the log separately: `docs(poc-4): extensibility diff evidence`.

### Task 10: Write-up and roadmap

**Files:**

- Create: `docs/research/poc/poc-4-release-model.md`
- Modify: `docs/ROADMAP.md` (a POC 4 outcome note under the Phase 1 table, after the POC 3 note)

- [ ] **Step 1:** Write the report:
  - verdict (PASS/FAIL against the spec's criteria);
  - the model as built: the tables, and which metadata keys each facade reads;
  - what had to bend, if anything, with each such field marked as a finding;
  - the parity table (POC 1 and POC 2 behaviours, and the test that covers each);
  - the one-record test;
  - the device table from the CSV, with evidence links;
  - the extensibility diff;
  - MVP implications for Phase 2 items 1–5;
  - open questions.
  - Every number and claim links to a test, the CSV or the evidence.
- [ ] **Step 2:** Add the ROADMAP note.
- [ ] **Step 3:** Run the root `pnpm lint && pnpm typecheck && pnpm test` (infra up), plus `cd sdk/android && ./gradlew test ktlintCheck`. Expected: all PASS; the SDK is unchanged.
- [ ] **Step 4: Commit** `docs(poc-4): results write-up and roadmap outcome`

## POC 4 exit check

- `one-record.test.ts` green: one row, both facades, both signatures verified, identical bytes.
- `poc-4-results.csv`: 6 device rows (expo and rn × D1–D3), all PASS, with evidence.
- `extensibility-diff.log` shows an empty diff over `poc/ota-cli/src` and `poc/release-api/src` for the `adapter-web` commit.
- No changes under `server/`, `cli/`, `sdk/`, or POC 1/2's `src/` (`git diff --stat main..HEAD -- server cli sdk poc/expo-server/src poc/rn-server/src` empty).
- CI green with the database-backed tests running.
