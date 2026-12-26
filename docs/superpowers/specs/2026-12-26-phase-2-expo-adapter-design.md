# Phase 2.3: Expo adapter design

Date: 2026-12-26. Status: approved approach, written for planning.
Builds on: Phase 2.2 release pipeline (PR #7, merged), POC 1 (`docs/research/poc/poc-1-expo-update-server.md`), POC 4 (`docs/research/poc/poc-4-release-model.md`).

## 1. Intent

A stock, unmodified Expo app (`expo-updates`) checks for updates, downloads them, applies patches and rolls back, all served by our real backend from releases published through the release pipeline. This is the first framework working end to end on production code. The CLI (build 4) will wrap the publish side; this build is the device side.

The pipeline already does the hard parts: it stores each release's customer-signed Expo manifest ("description") and rollback directive, picks what a device should get (`lookup`), and builds bsdiff patches. Build 3 adds the HTTP endpoints the app calls and serves files from storage.

## 2. Goals

- `GET /v1/expo/<app public id>/manifest` speaks Expo Updates protocol v1 to a stock client, from the release pipeline's records.
- `GET /v1/assets/<app public id>/<sha256>` serves release files (the URLs already inside every signed Expo and native description), with the bsdiff patch extension for the launch asset.
- The server never signs anything: it relays the bytes and signatures the customer made at publish.
- Proven on the Android emulator with the stock SDK 58 app from POC 1: update, patch, rollback, newer release after rollback.

## 3. Non-goals

- The CLI (build 4), the React Native engine's endpoints (build 5), the dashboard (build 6).
- Update analytics (download/install counts, the update funnel): comes with the dashboard.
- CDN, hosting, HTTPS termination: beta operations (build 7). Local SeaweedFS behind the API process.
- Expo's EAS-specific features: `expo-updates` "channel surfing" via `setUpdateURLAndRequestHeadersOverride`, EAS Insights, update branches. Our model is environment + channel.
- Expo protocol v0 (`expo-protocol-version: 0`): SDK 49+ sends v1; older SDKs are out of scope.

## 4. Anti-goals

- The server holding or using a private key to sign anything (customer-held keys, Phase 2.2).
- A device ever receiving a release older than the one it runs, or a release of another app/org.
- An unauthenticated endpoint that lets someone enumerate other organizations' apps, releases or files.

## 5. Constraints

- **Protocol (verified in `expo-updates` SDK 58 source, `android/.../loader/FileDownloader.kt`):**
  - Request headers the client sends: `expo-platform`, `expo-runtime-version`, `expo-protocol-version: 1`, `expo-current-update-id`, `expo-embedded-update-id`, `expo-expect-signature` (when code signing is configured), `EAS-Client-ID` (a stable per-install id), `expo-channel-name` only if the app sets it in `updates.requestHeaders`.
  - `204 No Content` with no body means "no update" for protocol ≥ 1 (FileDownloader.kt:506). It carries no signature, so the server needs no key for it.
  - A new update is a `multipart/mixed` reply with a `manifest` part (body = the signed manifest bytes, part header `expo-signature: sig="<b64>", keyid="<keyId>"`) and an `extensions` part (`{"assetRequestHeaders":{}}`, unsigned). Response headers `expo-protocol-version: 1`, `expo-sfv-version: 0`, `cache-control: private, max-age=0`.
  - A rollback is a `multipart/mixed` reply with one `directive` part (body = the signed rollback bytes, same signature header).
  - Patches (POC 1, not in the published spec): the client sends `A-IM: bsdiff` and `expo-current-update-id` when fetching the launch asset; the server may answer `226` with `im: bsdiff`, `expo-base-update-id: <base update id>`, `content-type: application/octet-stream`, body = bsdiff patch from the base's launch file to this one.
- **Pipeline facts this builds on (Phase 2.2):** Expo release id = manifest `id`; asset URLs are `<OTA_DELIVERY_URL>/v1/assets/<app public id>/<sha256>`; `lookup(tx, {appId, environment, channel, platform, runtimeVersion, deviceId, currentReleaseId})` returns `none | release | rollback` with the key's `keyId`; `findPatch(tx, orgId, fromSha, toSha)`; blobs at `blobKey(orgId, sha)`; patches at `patchKey(...)`.
- **Tenant isolation:** every tenant query still runs under forced RLS with `ota.org_id` set. Device requests carry no credential, so resolving `app public id → org` needs one new allowlisted SECURITY DEFINER function (the 8th), returning only what routing needs.

## 6. Design

### 6.1 Resolving the app (no credential)

New SECURITY DEFINER function `device_resolve_app(p_public_id text) returns table (org_id uuid, app_id uuid, framework text, platforms text[])`, owned by `ota_owner`, `SET search_path = public, pg_temp`, EXECUTE to `ota_app` only, reads through a `definer_select` policy on `apps` (TO ota_owner, SELECT), same pattern as `0002`/`0007`. Unknown id → zero rows. Added to the db-guard allowlist. Wrapped as `deviceResolveApp(db, publicId)` in `src/db/definer.ts`.

Everything after that runs in `withTenant(db, orgId, …)`.

### 6.2 Manifest endpoint

`GET /v1/expo/:appId/manifest` (public route, no auth guard; `@Public`).

1. `expo-platform` must be `android` or `ios`, and `expo-runtime-version` non-empty (≤ 255 chars): else `400` JSON error. `expo-protocol-version` other than `1` → `400`.
2. Resolve the app: unknown id, or framework ≠ `expo`, or platform not in the app's platforms → `404`.
3. Channel: `expo-channel-name` is `<environment>` or `<environment>/<channel>`; environment ∈ development|staging|production; channel defaults to `default`. Header absent → `production/default`. A malformed value → `400`. An unknown channel → `204` (lookup says none).
4. Device id: `EAS-Client-ID` (≤ 128 chars); absent → `400` (every v1 client sends it; without it rollout bucketing is meaningless).
5. `lookup(...)` with `currentReleaseId = expo-current-update-id`.
   - `none` → `204`, no body.
   - `release` → multipart `manifest` (stored `description` bytes, `expo-signature: sig="<descriptionSignature>", keyid="<keyId>"`) + `extensions`.
   - `rollback` → multipart `directive` (stored `rollback` bytes, signature header from `rollbackSignature`).
6. The signature header is always sent (signing is required on every app); `expo-expect-signature` doesn't change the reply.

Multipart encoding: port POC 1's `multipart.ts` (boundary, CRLF framing, per-part `content-type: application/json; charset=utf-8` and `content-disposition: form-data; name="<part>"`). Bytes are written exactly as stored; nothing re-serializes JSON.

### 6.3 Asset endpoint

`GET /v1/assets/:appId/:sha256` (public). Shared by Expo and the native engine (build 5).

1. `sha256` must be 64 lowercase hex, else `404`. Resolve the app (any framework) → `404` if unknown.
2. The sha must be a file of a committed release of this app (`release_files` join `releases`, status committed, app id) → else `404`. This stops serving arbitrary org blobs (e.g. another app's, or an uncommitted upload) through a guessed hash. Content type: that release file's `contentType`.
3. Patch: if `A-IM` lists `bsdiff`, `expo-current-update-id` names a committed release of the same app/platform/runtime, its launch file's sha differs, the requested sha is a launch file, and `findPatch(from, to)` exists → `226`, headers per §5, body streamed from storage. Otherwise fall through.
4. Full file: `200`, `content-type`, `content-length`, `cache-control: public, max-age=31536000, immutable` (content-addressed), body streamed from storage (`BlobStore.stream(key)` new method returning a Node stream and size). Missing object in storage (shouldn't happen) → `404`, logged.

### 6.4 Abuse limits

In-memory token buckets (single API instance at beta; replaced at build 7): manifest — 60 requests/minute per `(app, EAS-Client-ID)` and 600/minute per client IP; assets — 600/minute per IP. Over the limit → `429` with `retry-after`. My call; numbers are generous for `ON_LOAD` checks.

### 6.5 Configuration

Nothing new: `OTA_DELIVERY_URL` (default `OTA_PUBLIC_URL`) already fixes the asset host signed into descriptions. The Expo app sets `updates.url = <OTA_PUBLIC_URL>/v1/expo/<app public id>/manifest` and optionally `updates.requestHeaders['expo-channel-name']`. Documented in `server/README.md`.

### 6.6 Proof on a device

A device-run script (`poc/expo-e2e/`, throwaway until the CLI replaces its publish step) drives the real server:
- Creates org/project/expo app via the API, registers POC 1's RSA public key (`poc/expo-server/keys/public-key.pem`, keyid `main`; the private key stays git-ignored, used only locally to sign).
- Publishes with `expo export` from `poc/expo-apps/sdk-58` mapped through `poc/adapter-expo` → draft → upload → sign description and rollback → commit → deploy to `production/default`.
- Builds the SDK 58 app once with `OTA_POC_UPDATE_URL` = the new manifest URL, installs on the Android emulator (via `adb reverse`, as POC 4).
- Rows, each with screenshot + logcat: D0 embedded; D1 release 1 installs; D2 release 2 arrives as a patch (server log shows `226`); D3 rollback → embedded; D4 release 3 after rollback installs. Results in `docs/research/poc/phase-2-3-expo-e2e.md` + evidence folder.
- iOS Simulator: same rows if time allows; not required.

### 6.7 Tests (automated, real Postgres + SeaweedFS)

- Manifest: 400s (missing/bad platform, runtime, protocol, channel header, client id); 404s (unknown app, rn app, platform not enabled); 204 with no deployment and for an unknown channel; release reply byte-exact (manifest part body equals stored description; signature header verifies with the registered RSA public key using Expo's rules); rollback reply; device on current → 204; `expo-channel-name: staging/beta` routes to that channel; rollout split via `EAS-Client-ID`.
- Assets: full file bytes and headers; 404 for unknown sha, uncommitted upload, another app's file in the same org, another org's file; 226 patch that `bspatch` turns into the target; no patch when `A-IM` absent or base unknown → 200.
- Multipart parsing round-trip with a small test parser.
- Rate limit → 429.
- db-guard: `device_resolve_app` allowlisted, owned by ota_owner, pinned search_path, EXECUTE only to ota_app; returns nothing beyond the four columns.
- Isolation: device routes are public, so they're listed in `PUBLIC_ROUTES`; a test confirms an app public id of org A never yields org B's release or file.

### 6.8 Builder-check answers (my calls)

1. **Rollback reaches every device on every check** (lookup as built in Phase 2.2). The directive's `commitTime` is fixed (release createdAt + 1 ms), so the client applies it once and treats repeats as already applied; a device already on embedded stays there. A newer release's `createdAt` is later than that `commitTime` (createdAt is strictly increasing per app), so D4 installs. The adapter adds no suppression logic.
2. **Patches are built by the worker.** Tests call `new PatchWorker(...).runOnce()` before asserting `226`, and use a bundle pair known to diff small (a one-word edit, as POC 1). The device run starts the server with `PATCH_WORKER=on` and waits until the `patches` row exists (polling `patch_jobs` status, up to 60 s) before relaunching for D2; a `dropped` job fails D2 loudly rather than passing as a full download.
3. **Client IP is `request.ip`**, which honours `OTA_TRUST_PROXY`. Behind a proxy at beta, the proxy must be listed there; documented. The per-device bucket is the one that matters. Limits are constructor options so tests can use small numbers on their own app instance.
4. **Unknown channel → 204** on purpose: an app can ship before its channel exists. A malformed `expo-channel-name` → 400 with a JSON error; the Expo client logs it and keeps running its current update, so a typo is loud in logs without breaking the app.
5. **Assets of any committed release of the app are servable**, deployed or not. Files are content-addressed and already hash-checked by the client; the "never older" guarantee is about what the manifest offers.
6. **Content type:** taken from the newest committed release of the app that lists the sha. **Patch eligibility:** the requested sha must be the launch file of a committed release of the app with the base release's platform and runtime, and differ from the base's launch sha.

## 7. Approaches considered

- **A. Relay stored signed bytes; resolve the app with a definer function (chosen).** Small, keeps the server keyless, reuses lookup/patches. Cost: an 8th definer function.
- **B. Org slug in the URL instead of a definer function.** Still needs a cross-org lookup (slug → org id) before RLS can be set, and leaks org slugs into every app binary. No gain.
- **C. Re-sign manifests on the server with a managed key.** Contradicts customer-held keys; deferred to the optional KMS feature.

## 8. Calls left to the builder

Exact file layout under `server/src/expo/` and `server/src/delivery/`; the multipart port's internals; the rate limiter's data structure; the device-run script's shape.
