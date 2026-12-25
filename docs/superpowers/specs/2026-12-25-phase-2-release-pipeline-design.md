# Phase 2.2: Release pipeline — design

Status: approved approach (A), 2026-12-25. Builds on Phase 2.1 (backend core, merged in PR #6), POC 3 (patches, signing) and POC 4 (one release model).

## 1. Intent

Make "publish an update and roll it out safely" work end to end on the server, with signing keys the server never holds. A developer (through the CLI in build 4, or CI) uploads a build's files, registers a release whose update descriptions they signed locally, points a channel at it for all devices or a percentage, and can pause or roll back. The device-facing servers (Expo in build 3, React Native engine in build 5) sit on top of this build's lookup and storage. They are not part of it.

Why now: every later Phase 2 build (Expo adapter, CLI, RN engine, dashboard) needs the release record, storage and deploy rules to exist and be correct first.

## 2. Goals

1. Upload only missing files, straight to object storage, deduplicated by SHA-256 within an organization.
2. A release record that is framework-neutral (POC 4's shape) and holds the **customer-signed** update description and a **customer-signed rollback command**, stored and later served byte for byte.
3. The server verifies every signature against the app's active public key at publish and refuses unsigned or wrongly signed releases.
4. Deploy: a channel points at a release, for all devices or a percentage; pause; roll back to the app's built-in version; promote the same release to another environment's channel without re-signing.
5. A patch worker that makes bsdiff patches from recent releases on the same runtime.
6. One device lookup function — "serve this release", "roll back", or "nothing" — that builds 3 and 5 call.
7. Every change is audited and sits under the Phase 2.1 tenant isolation (both walls).

## 3. Non-goals

- Device-facing HTTP routes (the Expo protocol server is build 3; the native engine's routes are build 5).
- The CLI's `release`/`deploy`/`rollback` commands and the bundle compile step (build 4).
- The RN engine enforcing sequence numbers (build 5; this build only stores and checks them).
- CDN, multiple regions, hosting choice (build 7). Deleting releases or garbage-collecting blobs. Update analytics/funnel (dashboard, build 6). Cloud key storage (KMS, later).

## 4. Anti-goals

- **The server holds or uses a private key.** Never. Anything a device trusts is signed by the customer.
- **A device can be steered to code its owner didn't sign.** The server may choose *which* signed release a device gets, never alter one.
- **One tenant learns about another's files** (e.g. probing whether a hash exists elsewhere).
- **Rollback that silently doesn't happen** on one framework while the dashboard says it did.

## 5. Approaches considered

**Rollback semantics (decided by the owner: A).** Phones remember the newest release they've seen, and the stock Expo client never steps back to an older update on its own, so the server alone cannot put an older OTA release back.

- **A (chosen).** Dashboard/API rollback = back to the app's **built-in version**, using a rollback command the CLI signs at publish. To bring back an older OTA release, the developer re-releases it from the CLI/CI: same files, signed again with a new sequence number and time, nothing re-uploaded. Same rule on Expo and React Native; matches EAS Update's "republish".
- B. Dashboard rollback to the previous OTA release via an extra signed "go back to N-1" command. Works only for React Native with engine changes; impossible on stock Expo. Rejected: two behaviours behind one button.

**Who signs.** Settled before this build (customer-held keys, roadmap): the CLI or CI signs; the server verifies and stores bytes. POC 4's server-side signing per protocol is dropped.

**Job queue for the patch worker.** A Postgres table claimed with `FOR UPDATE SKIP LOCKED` (chosen: no new infrastructure; Valkey stays optional), versus a Valkey/BullMQ queue (more moving parts for one job type).

## 6. Design

### 6.1 Concepts

- **Protocol follows the app's framework.** `expo` apps publish `expo-updates-v1` releases (RSA `rsa-v1_5-sha256` signature, the app's RSA key). `react-native` apps publish `native-v1` releases (Ed25519, the app's Ed25519 key). A release carries exactly one signed description and one signed rollback command, for its app's protocol.
- **Release** (per app, platform, runtime version): the ordered file list (POC 4: `ord`, `role` launch|asset, `path`, `sha256`, `size`, `content_type`), opaque `metadata`, a message, the signed description bytes, the signed rollback-command bytes, the key used, its **sequence number**, and `created_at`. Immutable once committed.
- **Runtime version** stays an opaque string compared for equality only (POC 4). Expo runtime-version *policies* are resolved to a string by the CLI (build 4); the server never interprets them.
- **Sequence numbers** are allocated per app by the server when a release draft is opened: the description gets `2k`, its rollback command `2k+1`, the next release `2k+2`. A device accepts only a higher number than it has seen (enforced by the engine in build 5). So a rollback command beats the release it belongs to and anything older, and the next release beats the rollback. For Expo the same ordering is carried by times: the description's `createdAt` is the draft time, the rollback command's `commitTime` is `createdAt + 1 ms`, and the stock client never applies anything older than what it runs.
- **Deployment** (per channel, platform, runtime version): `current_release`, `previous_release` (what devices outside the rollout get), `rollout_percent` (0–100), `paused`, and `rolled_back_at`. A device's bucket is `sha256(deviceId + ":" + currentReleaseId) mod 100`, so each new release re-buckets devices.

### 6.2 Publish flow

1. **Draft.** `POST …/apps/:app/releases` with platform, runtime version, file list (sha256, size, path, role, content type, order), message and metadata. The server validates the set (POC 4's rules: exactly one launch file, safe unique paths, lowercase hex hashes, sizes > 0; limits: ≤ 2,000 files, each ≤ 50 MB, total ≤ 200 MB), allocates the sequence pair, fixes `createdAt`, and answers with the release id (UUID, used as the Expo update id), the sequence numbers, `createdAt`, the asset base URL to put inside the signed description, and, for each file the org's storage lacks, a short-lived (15 min) upload link.
2. **Upload.** The client PUTs missing files directly to storage.
3. **Commit.** `POST …/releases/:id/commit` with the signed description, its signature, the signed rollback command, its signature, and the key id. The server:
   - checks every listed file exists in storage, hashing any not yet verified once and recording it as a verified blob (size and SHA-256 must match);
   - checks the key is the app's **active** key with the algorithm the protocol needs;
   - verifies both signatures over the exact bytes;
   - parses both and checks they agree with the draft: release id, sequence numbers, `createdAt`/`commitTime`, runtime, platform, and that the description lists exactly the draft's files with matching hashes and URLs `<asset base>/<sha256>`;
   - stores the bytes as received, marks the release committed, audits `release.created`, and enqueues patch jobs.
   A draft not committed within 1 hour expires and its sequence numbers are skipped (gaps are fine).
4. **Asset URLs** inside the description are content-addressed under the app (`<OTA_DELIVERY_URL>/v1/assets/<app public id>/<sha256>`), so they are known before upload and survive any later move of storage or a CDN in front. Serving that route is build 3/5's job; this build defines the URL shape and a storage helper that streams or redirects to a blob.

### 6.3 Deploy, rollout, pause, rollback

- `PUT …/channels/:channel/deployments/:platform/:runtime` with `{ releaseId, rolloutPercent }` points the channel at a committed release of that app, platform and runtime. The previous current release becomes `previous_release`. It clears `rolled_back_at`. A release whose sequence number is lower than or equal to a rollback already served on that deployment is refused (`409 superseded_by_rollback`: re-release it instead), because devices would ignore it.
- `PATCH` the same resource to change `rolloutPercent` or `paused`. Paused means devices not already on the current release are offered `previous_release` (or nothing) — devices that have it keep it.
- `POST …/deployments/:platform/:runtime/rollback` sets `rolled_back_at`; from then on every device on that deployment gets the current release's signed rollback command.
- Promotion is just another deploy of the same release to a channel in another environment; no re-signing.
- Permissions: deploy, rollout, pause and rollback use the existing `env.act` on the channel's environment (production: admin and owner; CI tokens need publish scope there). Creating and committing releases needs a new `release.create`: developer and up, and CI tokens with publish scope on any environment of the app's project. Reading releases and deployments: `org.read` (viewer and up) and CI read scope.

### 6.4 Device lookup (internal, no route)

`lookup({ appId, environment, channel, platform, runtime, deviceId, currentReleaseId? })` →
- `{ kind: 'rollback', bytes, signature }` when the deployment is rolled back;
- `{ kind: 'release', release }` (the current release if the device's bucket < rollout percent and not paused, else `previous_release` if any);
- `{ kind: 'none' }` when nothing applies, or the chosen release is the one the device runs.

Pure and tested in isolation; builds 3 and 5 wrap it in HTTP. It never crosses runtimes or platforms.

### 6.5 Patch worker

- On commit, enqueue one job per earlier committed release on the same app, platform and runtime, up to the **3** most recent, for the launch file (patching assets is out of scope).
- A worker loop claims jobs with `FOR UPDATE SKIP LOCKED`, runs `bsdiff old new patch` on the two blobs, and stores the patch as a blob with `(from_sha256, to_sha256, algorithm 'bsdiff', patch_sha256, size)`. A patch not smaller than 70% of the target is dropped (not worth it). Failures retry 3 times with backoff and then stay failed and visible; a failed patch only means devices download the full file.
- `findPatch(fromSha, toSha)` for builds 3/5. Devices verify the patched result against the hash in the signed description, so server-made patches need no signature.
- **First, the open POC 3 check:** confirm a Hermes bundle compiled with `-base-bytecode` boots in a real app (the RN demo on the Android emulator). If it fails, the patch worker is still built (it works on any bytes) but POC 3's size win doesn't hold, which is recorded for the CLI build.

### 6.6 Storage

- SeaweedFS through the plain S3 API (bucket `ota-artifacts`, prefix `server/`), configured by `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_FORCE_PATH_STYLE`. Moving to R2 or S3 is configuration.
- Blobs are namespaced per organization: `server/orgs/<org uuid>/blobs/<sha256>`; patches under `…/patches/<from>-<to>`. Dedup is within an org only (anti-goal 3).
- Upload links are presigned PUTs; the commit step is the integrity check.

### 6.8 Builder-check answers (my calls, 2026-12-25)

1. **Signed bytes per protocol.** The stored bytes are the only truth; there is no canonical re-encoding. The server has one parser/checker module per protocol (`expo-updates-v1`, `native-v1`), with zod schemas, written from these shapes:
   - **expo-updates-v1:** the description is the Expo protocol v1 manifest JSON (the multipart `manifest` part body: `id`, `createdAt`, `runtimeVersion`, `launchAsset`, `assets`, `metadata`, `extra`), as POC 4's facade built it, with asset `hash` = Base64URL SHA-256, `key` = hex SHA-256, `url` = `<asset base>/<sha256>`. The platform is not in Expo's manifest; it is bound by the draft and the deployment. The rollback command is the directive JSON `{"type":"rollBackToEmbedded","parameters":{"commitTime":"<createdAt + 1 ms, ISO>"}}`. Expo carries no sequence number; ordering is by time (6.1). Signatures are `rsa-v1_5-sha256` over the exact bytes; the `expo-signature` header value is rebuilt by the device server from the stored signature and key id.
   - **native-v1:** POC 2's payload (`sdk/test-vectors/manifests.json`: `id`, `createdAt`, `runtimeVersion`, `platform`, `launchAsset{path,sha256,size}`, `assets[]`) **plus** `sequence` (integer, `2k`) and a `url` on each file (`<asset base>/<sha256>`). The rollback command is `{"type":"rollBackToEmbedded","id":"<release id>","sequence":2k+1,"commitTime":"<createdAt + 1 ms>","runtimeVersion":…,"platform":…}`. Ed25519 over the exact payload bytes. The engine learns to read `sequence` and `url` in build 5; until then nothing serves native releases. A rollback command can never change runtime or platform (checked at commit).
2. **Rollback is per deployment.** Rolling back stores the current release's rollback sequence on the deployment (`rollback_sequence`, plus `rolled_back_at`). A later deploy on *that* deployment is refused when the release's sequence ≤ `rollback_sequence` (so the rolled-back release itself and anything older are refused: re-release instead). Other deployments, including other environments' channels, are unaffected.
3. **Lookup details.** `none` means "keep what you run" (an OTA release or the built-in version). The lookup never offers a release whose sequence (Expo: `createdAt`) is lower than the device's current release when `currentReleaseId` is known; it returns `none` instead. A rolled-back deployment's rollback command goes to every device on it, including ones already on the built-in version (harmless; builds 3/5 may short-cut). Pause with no `previous_release` → `none` for devices not on the current release.
4. **Draft/commit concurrency.** Commit is idempotent: the same bytes again → 200 with the same release; different bytes → `409 already_committed`. A commit whose sequence is lower than the newest committed release for the same app, platform and runtime is refused with `409 stale_draft` (draft again). `createdAt` is allocated strictly increasing per app (`max(now, last createdAt + 2 ms)`), so the `+1 ms` rollback time never collides. Sequence allocation is one row-locked counter per app.
5. **Authorization.** `release.create` is added to the permission table: developer and up for people. For CI tokens it is allowed when the token has publish scope on any environment of the app's project. `decide()` gains this as an explicit case (env undefined = "any environment of the project"), with matrix and isolation coverage. Reading releases, drafts and deployments: `org.read` and CI read scope; there is no creator-only rule.
6. **Integrity of uploads.** Upload links point to a per-draft staging key (`server/orgs/<org>/uploads/<draft>/<sha256>`), never at a blob. At commit the server streams each staged file once (up to the 200 MB release limit, synchronously), checks size and SHA-256, and server-side copies it to `blobs/<sha256>`, recording `verified_at`. Blobs are written only by the server, so a verified blob can't be overwritten through a presigned link. Expired drafts' staging files are deleted by the worker.
7. **Presign headers.** Sign `Content-Length` when the S3 client supports it, so storage refuses oversize bodies. SHA-256 is enforced by the commit check (6), not by the storage.
8. **The `-base-bytecode` boot check** does not block the server tasks. It runs on the local Android emulator (not CI), its result is recorded in `docs/research/poc/`, and it informs the CLI build. The patch worker is built either way.

### 6.7 Data (all tenant tables, under the Phase 2.1 RLS rule)

`blobs` (org, sha256, size, verified_at), `releases` (+ `release_files`), `deployments`, `patch_jobs`, `patches`, and a per-app sequence counter. Exact columns are the plan's job; every table has `org_id` and the uniform policy, and the isolation suite and permissions matrix extend to the new routes.

## 7. Constraints

- Server code follows Phase 2.1: NestJS on Fastify, Drizzle, zod via `ZodPipe`, `@Requires`/`@Public` on every route, `tenantTx`, `audit()`, error body `{error:{code,message,fields?}}`, foreign org → 404, OpenAPI coverage test.
- Tests run against real Postgres, SeaweedFS and the real `bsdiff`/`bspatch` binaries (CI installs bsdiff already). Signing in tests uses keys generated per run.
- Local dev runs postgres, s3, mail only (ClickHouse and Valkey stay off).
- `poc/`, `cli/`, `sdk/` are not modified.

## 8. Left to the builder

Column names and indexes; the exact JSON of the draft/commit requests beyond the fields named; how the patch worker is started (in-process interval vs a separate entry point, as long as tests can run it deterministically); the S3 client library.
