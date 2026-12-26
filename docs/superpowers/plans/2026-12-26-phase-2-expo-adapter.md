# Phase 2.3 Expo Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stock `expo-updates` client updates, patches and rolls back from releases served by the real backend.

**Architecture:** Two public device routes in `server/` — the Expo manifest endpoint and a shared asset endpoint. An app's public id is resolved to its org by one new SECURITY DEFINER function; everything else runs under forced RLS and reuses Phase 2.2's `lookup`, `findPatch` and `BlobStore`. The server relays the customer's stored signed bytes; it signs nothing.

**Tech Stack:** NestJS 12 on Fastify, Drizzle, Postgres (FORCE RLS), SeaweedFS (S3 API), Vitest against real services, Android emulator for the device run.

**Spec:** `docs/superpowers/specs/2026-12-26-phase-2-expo-adapter-design.md`

## Global Constraints

- Routes: `GET /v1/expo/:appId/manifest` and `GET /v1/assets/:appId/:sha256`, both `@Public()`, both listed in `PUBLIC_ROUTES` (`server/test/helpers/world.ts`).
- Manifest reply headers: `expo-protocol-version: 1`, `expo-sfv-version: 0`, `cache-control: private, max-age=0`, `content-type: multipart/mixed; boundary=<b>`.
- Part signature header, exactly: `expo-signature: sig="<base64>", keyid="<keyId>"`.
- No update → `204`, empty body. Rollback → one `directive` part. Release → `manifest` part + `extensions` part with body `{"assetRequestHeaders":{}}` (unsigned).
- Required request headers: `expo-platform` ∈ android|ios, `expo-runtime-version` (1–255 chars), `expo-protocol-version` = `1`, `EAS-Client-ID` (1–128 chars). Otherwise `400` `{ "error": { "code": "bad_request", "message": … } }`.
- `expo-channel-name`: `<env>` or `<env>/<channel>`, env ∈ development|staging|production, channel default `default`; absent → `production/default`; malformed → `400`; unknown channel → `204`.
- Patch reply: `226`, `im: bsdiff`, `expo-base-update-id: <base release id>`, `content-type: application/octet-stream`, `content-length`.
- Full asset reply: `200`, `content-type` from the newest committed release of the app listing the sha, `content-length`, `cache-control: public, max-age=31536000, immutable`.
- Rate limits (defaults): manifest 60/min per `(appId, EAS-Client-ID)` and 600/min per `request.ip`; assets 600/min per `request.ip`; over → `429` with `retry-after` (seconds).
- New definer function is the 8th on the allowlist; owned by `ota_owner`, `SET search_path = public, pg_temp`, EXECUTE only to `ota_app`.
- Bytes are sent exactly as stored; never re-serialize stored JSON.

## Review Focus

1. A rolled-back deployment queried by a device already on embedded (no/embedded `expo-current-update-id`) → still the same directive bytes (fixed commitTime), never a 500. Test in Task 4.
2. `expo-current-update-id` in upper case (iOS sends upper-case UUIDs) → treated as the same release; device on current gets `204`. Test in Task 4.
3. An asset sha that exists as a blob in the org but belongs only to another app, or only to an uncommitted draft → `404`. Test in Task 5.
4. `A-IM: bsdiff` with an `expo-current-update-id` of a release from another runtime → full `200`, never a cross-runtime patch. Test in Task 5.
5. A storage object missing for a committed file → `404` (logged), not a hung or 500 stream. Test in Task 5.

---

### Task 1: `device_resolve_app` definer function

**Files:**
- Create: `server/drizzle/0008_device_resolve_app.sql` (via `npx drizzle-kit generate --custom --name device_resolve_app`)
- Modify: `server/src/db/definer.ts`, `server/test/db-guard.test.ts` (allowlist + "eight")
- Test: `server/test/device-resolve.test.ts`

**Interfaces:**
- Produces: `deviceResolveApp(db: Executor, publicId: string): Promise<{ orgId: string; appId: string; framework: string; platforms: string[] } | null>`

- [ ] **Step 1: Failing tests:** `resolves an app's public id to its org, internal id, framework and platforms`; `an unknown or malformed id resolves to null`; `callable by ota_app with no ota.org_id set`.
- [ ] **Step 2:** `npx vitest run test/device-resolve.test.ts` → FAIL (module export missing).
- [ ] **Step 3:** Migration: `CREATE POLICY "definer_select" ON "apps" … FOR SELECT TO ota_owner USING (true)`; `CREATE FUNCTION device_resolve_app(p_public_id text) RETURNS TABLE (org_id uuid, app_id uuid, framework text, platforms text[]) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT a.org_id, a.id, a.framework, a.platforms FROM apps a WHERE a.public_id = p_public_id $$`; `REVOKE ALL … FROM PUBLIC`; `GRANT EXECUTE … TO ota_app`. Wrapper in `definer.ts`. Allowlist `'device_resolve_app'` (alphabetical position) and rename the test to "eight".
- [ ] **Step 4:** Same + `test/db-guard.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(server): device_resolve_app lookup for public device routes`.

### Task 2: Multipart encoder and `BlobStore.stream`

**Files:**
- Create: `server/src/expo/multipart.ts`, `server/test/helpers/multipart.ts` (test parser)
- Modify: `server/src/storage/blob-store.ts`
- Test: `server/test/multipart.test.ts`, `server/test/blob-store.test.ts`

**Interfaces:**
- Produces: `interface MultipartPart { name: string; body: Buffer; headers?: Record<string, string> }`; `encodeMultipart(parts: MultipartPart[]): { body: Buffer; boundary: string }` (each part: `content-type: application/json; charset=utf-8`, `content-disposition: form-data; name="<name>"`, extra headers, CRLF framing, body bytes untouched); test helper `parseMultipart(body: Buffer, contentType: string): { name: string; headers: Record<string, string>; body: Buffer }[]`.
- Produces: `BlobStore.stream(key: string): Promise<{ body: Readable; size: number } | null>` (null when missing).

- [ ] **Step 1: Failing tests:** `round-trips two parts with their headers and exact bytes (including CRLF inside a body)`; `boundary never occurs inside a part body`; `stream returns the bytes and size; null for a missing key`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Port `poc/expo-server/src/multipart.ts` to Buffers; boundary random hex, regenerated if found in a body. `stream` via `GetObjectCommand` (`ContentLength`), missing → null.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(server): multipart encoder and streamed blob reads`.

### Task 3: Device rate limiter

**Files:**
- Create: `server/src/delivery/rate-limit.ts`
- Test: `server/test/device-rate-limit.test.ts`

**Interfaces:**
- Produces: `class RateLimiter { constructor(limit: number, windowMs = 60_000, now = () => Date.now()); take(key: string): { ok: true } | { ok: false; retryAfterSec: number } }` (fixed window per key; evicts expired windows on access so memory stays bounded); `interface DeviceLimits { manifestPerDevice: number; manifestPerIp: number; assetsPerIp: number }`, `DEFAULT_DEVICE_LIMITS = { manifestPerDevice: 60, manifestPerIp: 600, assetsPerIp: 600 }`; Nest provider token `DEVICE_LIMITS` in `src/tokens.ts`, injectable via `AppDeps.deviceLimits?`.

- [ ] **Step 1: Failing tests:** `allows limit calls per window then refuses with retryAfterSec ≥ 1`; `keys are independent`; `a new window allows again`; `expired keys are evicted`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(server): in-memory device rate limiter`.

### Task 4: Expo manifest endpoint

**Files:**
- Create: `server/src/expo/expo.controller.ts`, `server/src/expo/expo-headers.ts` (header parsing)
- Modify: `server/src/app.module.ts`, `server/src/main.ts` (pass `deviceLimits`), `server/test/helpers/app.ts` (optional `deviceLimits`), `server/test/helpers/world.ts` (`PUBLIC_ROUTES`), `server/test/helpers/release-flow.ts` (an `expo` app + RSA key + `publishExpo`)
- Test: `server/test/expo-manifest.test.ts`

**Interfaces:**
- Consumes: `deviceResolveApp` (Task 1), `encodeMultipart` (Task 2), `RateLimiter` (Task 3), `lookup(tx, LookupQuery): Promise<LookupResult>` and `withTenant(db, orgId, fn)` (Phase 2.2).
- Produces: `parseExpoRequest(headers): { platform; runtimeVersion; deviceId; currentReleaseId?: string; environment: EnvName; channel: string } | { error: string }` (lower-cases `expo-current-update-id`).

- [ ] **Step 1: Failing tests** (real app, `releaseFlow` expo helpers, POC-style RSA key from `test/helpers/signing.ts`):
  - 400 for each of: no/bad `expo-platform`, no `expo-runtime-version`, `expo-protocol-version: 0`, no `EAS-Client-ID`, `expo-channel-name: "prod/"` and `"nope"`.
  - 404: unknown app id; a react-native app's id; platform not enabled on the app.
  - 204 (empty body): nothing deployed; `expo-channel-name: production/missing`.
  - release: 200 multipart, headers per Global Constraints; `manifest` part body `equals` the stored description bytes; its `expo-signature` parses to `sig`/`keyid` and `sig` verifies with the RSA public key over those bytes; `extensions` body is `{"assetRequestHeaders":{}}` with no signature header.
  - device whose `expo-current-update-id` is the current release (also in UPPER CASE) → 204.
  - rollback: one `directive` part equal to the stored rollback bytes, signature verifies; asked twice, and with no `expo-current-update-id` → identical bytes.
  - `expo-channel-name: staging/beta` gets the release deployed there and not production's.
  - rollout 50%: across 200 `EAS-Client-ID`s both releases are served, each ≥ 60 times.
  - 429 after `manifestPerDevice` calls with a test app built with `deviceLimits: { manifestPerDevice: 3, … }`, with `retry-after`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement per spec §6.2 and §6.8.1/4: parse → limit → resolve → `withTenant` → `lookup` → 204 / multipart. Raw reply via `reply.raw`-free Fastify `reply.header(...).send(buffer)`.
- [ ] **Step 4:** Run → PASS; full server suite green (route discovery sees the new public route).
- [ ] **Step 5: Commit** `feat(server): Expo Updates v1 manifest endpoint`.

### Task 5: Asset endpoint with bsdiff patches

**Files:**
- Create: `server/src/delivery/assets.controller.ts`, `server/src/delivery/assets.service.ts`
- Modify: `server/src/app.module.ts`, `server/test/helpers/world.ts` (`PUBLIC_ROUTES`)
- Test: `server/test/assets.test.ts`

**Interfaces:**
- Consumes: `deviceResolveApp`, `BlobStore.stream`, `findPatch(tx, orgId, fromSha, toSha)`, `PatchWorker.runOnce()` (tests), `RateLimiter`.
- Produces: `GET /v1/assets/:appId/:sha256`.

- [ ] **Step 1: Failing tests:**
  - full file: bytes equal, `content-type` of the newest release listing it, `content-length`, immutable cache header.
  - 404: sha not 64 lowercase hex; unknown app; sha only in an uncommitted draft; sha only in another app of the same org; sha of another org's release; committed file whose storage object was deleted.
  - patch: two releases whose bundles differ by one word, `runOnce()`, then `A-IM: bsdiff` + `expo-current-update-id: <r1>` on r2's launch sha → 226 with `im`, `expo-base-update-id: <r1>`; `bspatch(r1 bytes, body)` equals r2 bytes.
  - no patch → 200 full: `A-IM` absent; base id unknown; base from another runtime; requested sha is an asset, not a launch file; patch not built yet.
  - 429 after `assetsPerIp` with a small-limit test app.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement per spec §6.3 and §6.8.5/6. Stream bodies (`reply.send(stream)`), never buffer whole files.
- [ ] **Step 4:** Run → PASS; full suite green.
- [ ] **Step 5: Commit** `feat(server): asset delivery with bsdiff patches`.

### Task 6: Isolation, OpenAPI, docs

**Files:**
- Modify: `server/test/isolation.test.ts` (device routes: org A's app id never yields org B's data), `server/test/openapi.test.ts` if public routes need listing, `server/README.md` (Expo app setup: `updates.url`, `expo-channel-name`, code signing certificate/keyid, rate limits, `OTA_TRUST_PROXY`), `docs/ROADMAP.md` (Phase 2.2 merged in PR #7; Phase 2.3 status line)

- [ ] **Step 1: Failing test:** `a device request for org A's app never returns org B's release or file` (B deploys a release with a known sha; A's app id + that sha → 404; A's manifest never contains B's release id).
- [ ] **Step 2:** Run → FAIL or PASS. A pass means the earlier tasks already enforce it; keep the test as a guard and ledger it.
- [ ] **Step 3:** Docs.
- [ ] **Step 4:** `pnpm lint && pnpm typecheck && npx turbo run test build --force` → exit 0.
- [ ] **Step 5: Commit** `test(server): device routes isolation; docs`.

### Task 7: Device run on the Android emulator

**Files:**
- Create: `poc/expo-e2e/run.sh`, `poc/expo-e2e/publish.ts` (API-driven publish using `poc/adapter-expo` + POC 1's RSA key), `docs/research/poc/phase-2-3-expo-e2e.md`, `docs/research/poc/phase-2-3-expo-e2e/` (screenshots, logcat, server log excerpt)

- [ ] **Step 1:** Start infra + server (`PATCH_WORKER=on`), create org/project/expo app (android+ios) and register `poc/expo-server/keys/public-key.pem` as RSA key `main` through the API.
- [ ] **Step 2:** Build `poc/expo-apps/sdk-58` once with `OTA_POC_UPDATE_URL=http://localhost:4000/v1/expo/<app id>/manifest` and runtime `poc-1`; `adb reverse tcp:4000 tcp:4000` (and the S3 port if `OTA_DELIVERY_URL` points there — it doesn't: assets come through the API).
- [ ] **Step 3:** Rows, each with screenshot + logcat + the server log line:
  - D0 embedded on first launch.
  - D1 release 1 (label `v1`) deployed → installs (two cold starts).
  - D2 release 2 (`v2`, one-word change) → wait for the patch job `done` (≤ 60 s) → installs, server log shows `226` for the launch asset.
  - D3 rollback → back to embedded.
  - D4 release 3 (`v3`) deployed → installs.
- [ ] **Step 4:** Expected: all five PASS. Any FAIL: record evidence and the cause, fix server code test-first if it's ours.
- [ ] **Step 5: Commit** `docs: Phase 2.3 Expo end-to-end on the emulator`.
