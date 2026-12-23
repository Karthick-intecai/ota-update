# POC 1: Expo Update Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove, with recorded evidence, whether a stock `expo-updates` client can be served entirely by our own TypeScript server. The server must handle updates, signatures, bsdiff patches, rollback and crash recovery, across 3 Expo SDKs on Android and iOS.

**Architecture:** `poc/expo-server` is a small Fastify app that reads updates from disk. It builds Expo Updates protocol v1 multipart responses, signs them with RSA-SHA256, and serves assets. For the launch asset it serves bsdiff patches when the client asks. Three throwaway Expo apps under `poc/expo-apps/` (SDK 58, 57, 56) point at it from release builds. A runbook drives 6 experiments, and the results go in a write-up.

**Tech Stack:** Node 24, TypeScript 6, Fastify 5, Vitest. Patches use Homebrew `bsdiff` on the Mac and the apt `bsdiff` package in CI. Apps use Expo SDK 58/57/56 with `expo-updates` and `expo-build-properties`.

**Spec:** `docs/superpowers/specs/2026-12-22-poc-1-expo-update-server-design.md`

## Global Constraints

- **The client stays stock.** Never fork, patch or monkey-patch `expo-updates`.
- **Safety checks stay on.** Code signing is enabled in every app, and anti-bricking measures are never disabled.
- **Every experiment uses a release build.** Development builds don't check for updates.
- **Protocol:** Expo Updates protocol v1 (https://docs.expo.dev/technical-specs/expo-updates-1/).
  - Response headers: `expo-protocol-version: 1`, `expo-sfv-version: 0`, `cache-control: private, max-age=0`.
  - The body is `multipart/mixed`, with parts named `manifest`, `extensions` and `directive`.
- **Asset hash:** base64url (no padding) SHA-256 of the file bytes. The asset `key` is the MD5 hex of the file bytes.
- **Signature:** RSA PKCS#1 v1.5 SHA-256 over the exact bytes of the part body, sent as the part header `expo-signature: sig="<base64>", keyid="main"`. App metadata is `{"keyid":"main","alg":"rsa-v1_5-sha256"}`.
- **Patch extension** (verified in `expo-updates@58.0.24` `FileDownloader.kt`/`.swift`):
  - The request has header `A-IM: bsdiff` and `Expo-Current-Update-Id`.
  - The patch response is status `226` with headers `im: bsdiff` and `expo-base-update-id: <base id>`, and the body is the bsdiff patch.
  - Only the launch asset is patched.
- **Server:** port `4100`, runtime version `poc-1`.
- **Throwaway code:** everything lives in `poc/`, `examples/expo-app` is untouched, and native builds run one at a time.

## Review Focus

1. **Asset path traversal** (`asset=../../keys/private-key.pem`): must return 404, never a file outside the update directory. The test is in Task 1.
2. **Runtime version with no updates, or `expo-platform` missing or invalid:** the first returns a signed `noUpdateAvailable` directive; a bad platform returns 400, never a 500. Tests are in Task 1.
3. **`Expo-Current-Update-Id` names an unknown or deleted update, or the asset isn't the launch asset:** serve the full asset with 200 and no `im` header. Tests are in Task 4.
4. **Two devices request the same patch at the same moment:** both get a valid patch. Patch generation writes a temp file and then renames it. The test is in Task 4.
5. **Client sends `expo-expect-signature` but the server has no private key:** fail loudly with 500 and a clear message, never send an unsigned manifest. The test is in Task 3.

---

## File Structure

```
poc/expo-server/
  package.json            @ota/poc-expo-server (added to pnpm-workspace.yaml)
  tsconfig.json, vitest.config.ts
  src/types.ts            Platform, StoredUpdate, Manifest, PocState
  src/store.ts            read updates/state from disk
  src/manifest.ts         StoredUpdate -> Manifest JSON
  src/multipart.ts        encode multipart/mixed
  src/signing.ts          RSA-SHA256 sign + expo-signature header
  src/patch.ts            bsdiff patch generation + cache
  src/publish.ts          expo export dir -> stored update
  src/app.ts              buildApp(): routes /api/manifest, /api/assets
  src/main.ts             listen on 0.0.0.0:4100
  scripts/publish.sh      export + config + publish for an app dir
  test/fixtures/          two tiny fake exports
  test/helpers.ts         parseMultipart() for tests
  test/*.test.ts
  keys/                   private-key.pem (git-ignored), certificate.pem (committed)
  updates/                runtime data (git-ignored)
poc/expo-apps/sdk-58|sdk-57|sdk-56/   npm-managed throwaway apps (not workspace members)
docs/research/poc/poc-1-expo-update-server.md   results write-up
```

**Disk layout of a stored update (decided):** `updates/<runtimeVersion>/<updateId>/` holds:
- `update.json`: `{ "id": "<uuid>", "createdAt": "<ISO>" }`
- `expoConfig.json`
- the `expo export` output, unchanged (`metadata.json`, `_expo/...`, `assets/...`)
- `patches/` (a cache)

The latest update is the one with the greatest `createdAt`. Experiment switches live in `updates/state.json`: `{ "rollBackToEmbedded"?: boolean, "tamperSignature"?: boolean }`. The server reads it on every request.

---

### Task 1: Store, manifest, multipart and the two routes (unsigned)

**Files:**
- Create: `poc/expo-server/{package.json,tsconfig.json,vitest.config.ts}`, `src/{types,store,manifest,multipart,app,main}.ts`, `test/helpers.ts`, `test/fixtures/updates/poc-1/{11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222}/…`, `test/manifest.test.ts`, `test/assets.test.ts`
- Modify: `pnpm-workspace.yaml` (add `poc/expo-server`), `.gitignore` (add `poc/expo-server/updates/`, `poc/expo-server/keys/private-key.pem`)

**Interfaces:**
- Produces:
  - `type Platform = 'ios' | 'android'`
  - `interface StoredUpdate { id: string; createdAt: string; runtimeVersion: string; dir: string; launchAsset: string /* path relative to dir */; assets: { path: string; ext: string }[]; expoConfig: Record<string, unknown> }`
  - `loadLatestUpdate(updatesDir: string, runtimeVersion: string, platform: Platform): Promise<StoredUpdate | null>`
  - `loadUpdate(updatesDir: string, runtimeVersion: string, id: string, platform: Platform): Promise<StoredUpdate | null>`
  - `readState(updatesDir: string): Promise<PocState>` (returns `{}` if the file is missing)
  - `buildManifest(u: StoredUpdate, platform: Platform, baseUrl: string): Promise<Manifest>`
  - `encodeMultipart(parts: { name: string; contentType: string; body: string; headers?: Record<string, string> }[]): { body: Buffer; boundary: string }`
  - `buildApp(opts: { updatesDir: string; baseUrl: string; privateKeyPem?: string }): FastifyInstance`
  - Asset URL format: `${baseUrl}/api/assets?runtimeVersion=<rv>&updateId=<id>&platform=<p>&asset=<relative path>`

Fixtures: each update dir has `update.json` (createdAt `2026-12-01T00:00:00Z` and `2026-12-02T00:00:00Z`), `expoConfig.json` `{"name":"fixture"}`, and a `metadata.json` in `expo export` shape:

```json
{ "version": 0, "bundler": "metro", "fileMetadata": {
  "android": { "bundle": "_expo/static/js/android/entry.hbc", "assets": [{ "path": "assets/a1", "ext": "png" }] },
  "ios":     { "bundle": "_expo/static/js/ios/entry.hbc",     "assets": [] } } }
```

The bundle files contain a few KB of text. The second update's bundle differs from the first by one line.

- [ ] **Step 1: Write the failing tests** in `test/manifest.test.ts` and `test/assets.test.ts`, using `app.inject` and `parseMultipart`:
  - `latest update manifest`: GET `/api/manifest` with `expo-protocol-version: 1`, `expo-platform: android`, `expo-runtime-version: poc-1`, `accept: multipart/mixed`. Expect:
    - status 200, with headers `expo-protocol-version` = `1`, `expo-sfv-version` = `0`, `cache-control` = `private, max-age=0`, and content-type starting `multipart/mixed; boundary=`
    - a part named `manifest` with `id` = `22222222-…`, `runtimeVersion` = `poc-1`, and `launchAsset.hash` = base64url sha256 of the fixture bundle
    - `launchAsset.contentType` = `application/javascript`, and `launchAsset.url` containing `/api/assets?` and `updateId=22222222`
    - `assets[0].fileExtension` = `.png`, and `extra.expoClient.name` = `fixture`
    - a part named `extensions` equal to `{"assetRequestHeaders":{}}`
  - `already on latest → noUpdateAvailable`: the same request plus `expo-current-update-id: 22222222-…` returns a `directive` part `{"type":"noUpdateAvailable"}` and no `manifest` part.
  - `unknown runtime → noUpdateAvailable`: `expo-runtime-version: nope` returns the same directive.
  - `bad platform → 400`: platform `web` and a missing platform both return 400.
  - `asset served`: GET the `launchAsset.url` path returns 200, body bytes equal to the fixture file, content-type `application/javascript`. The `.png` asset returns `image/png`.
  - `asset path traversal → 404`: `asset=../../../package.json` and `asset=%2e%2e%2fupdate.json` both return 404.
- [ ] **Step 2: Run** `pnpm --filter @ota/poc-expo-server test`. Expected: FAIL, because the modules don't exist.
- [ ] **Step 3: Implement the files above.**
  - Resolve asset paths with `path.resolve(dir, asset)` and reject anything not under `dir + path.sep`. Only files listed in `metadata.json` or the launch bundle are servable.
  - Use the Fastify logger, logging method, url, status, `a-im` and response bytes. These logs are experiment evidence.
  - `main.ts` reads `OTA_POC_PORT` (default 4100), `OTA_POC_BASE_URL` (required) and `OTA_POC_UPDATES_DIR` (default `./updates`). It loads `keys/private-key.pem` if present.
- [ ] **Step 4: Run tests.** Expected: all pass. Also run `pnpm --filter @ota/poc-expo-server lint typecheck`; both must pass.
- [ ] **Step 5: Commit** `feat(poc-1): expo protocol v1 manifest and asset routes`.

### Task 2: Publish script

**Files:** Create `src/publish.ts`, `scripts/publish.sh`, `test/publish.test.ts`

**Interfaces:**
- Consumes: `loadLatestUpdate` (Task 1)
- Produces: `publishUpdate(opts: { exportDir: string; expoConfigPath: string; updatesDir: string; runtimeVersion: string; now?: Date }): Promise<{ id: string; dir: string }>`

- [ ] **Step 1: Write the failing tests**, using a temp `updatesDir` and the Task 1 fixture export as `exportDir`:
  - `publish creates update`: the returned `id` matches the UUID v4 regex, and `update.json` has that id and `createdAt === now.toISOString()`. `loadLatestUpdate(…, 'poc-1', 'android')` returns it.
  - `second publish becomes latest`: publish with `now` set to T and then T+1s; the latest is the second.
  - `missing metadata.json → throws` with a message containing `metadata.json`.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement `publishUpdate`** by copying the export directory recursively (`fs.cp`), then writing `update.json` and `expoConfig.json`.
  - `scripts/publish.sh <app-dir> [runtimeVersion=poc-1]` runs, inside `<app-dir>`:
    - `npx expo export --platform android --platform ios --output-dir <tmp>`
    - `npx expo config --json --type public > <tmp>/expoConfig.json`
  - It then calls `publishUpdate` through `node --experimental-strip-types src/publish.ts` (a CLI entry when it's run as main) and prints the new id.
- [ ] **Step 4: Run tests.** Expected: pass.
- [ ] **Step 5: Commit** `feat(poc-1): publish expo export output as an update`.

### Task 3: Code signing, tamper switch and rollBackToEmbedded directive

**Files:** Create `src/signing.ts`, `test/signing.test.ts`; Modify `src/app.ts`

**Interfaces:**
- Consumes: `buildApp`, `readState` (Task 1)
- Produces:
  - `signBody(body: string, privateKeyPem: string): string` (base64)
  - `signatureHeader(sigB64: string, keyid?: string): string`, which returns `sig="<b64>", keyid="main"`

The tests generate an RSA-2048 key pair and a self-signed certificate. Use `crypto.generateKeyPairSync`; verification only needs the public key.

- [ ] **Step 1: Write the failing tests**:
  - `signed manifest verifies`: the request carries `expo-expect-signature: sig, keyid="main", alg="rsa-v1_5-sha256"` and the app has the key. The `manifest` part has an `expo-signature` header matching `/^sig="[A-Za-z0-9+/=]+", keyid="main"$/`, and `crypto.verify('sha256', partBody, publicKey, sig)` is true.
  - `directive is signed too`: a `noUpdateAvailable` directive part carries a signature that verifies.
  - `no expect header → no signature header`.
  - `expect signature but no key → 500`: the body contains `code signing requested but no private key configured`.
  - `tamperSignature`: with `state.json` set to `{"tamperSignature":true}`, the signature header is present and verify is **false**.
  - `rollBackToEmbedded`: with `state.json` set to `{"rollBackToEmbedded":true}`, the response has a `directive` part `{"type":"rollBackToEmbedded","parameters":{"commitTime":<ISO string>}}`, it's signed, and there's no `manifest` part.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** For tamper, sign the body with one byte appended, so the signature is well-formed but wrong. Set `commitTime` to the server's current time at request.
- [ ] **Step 4: Run tests.** Expected: pass.
- [ ] **Step 5: Generate the shared POC signing keys.** Run `npx --yes expo-updates codesigning:generate --key-output-directory poc/expo-server/keys --certificate-output-directory poc/expo-server/keys --certificate-validity-duration-years 10 --certificate-common-name "OTA POC"` from a POC app dir once it exists (Task 5), or here via `npx`.
  - Commit `certificate.pem` only. The private key stays git-ignored.
  - Confirm with `git check-ignore poc/expo-server/keys/private-key.pem`, which should print the path.
- [ ] **Step 6: Commit** `feat(poc-1): RSA code signing, tamper switch, rollBackToEmbedded`.

### Task 4: bsdiff patches for the launch asset

**Files:** Create `src/patch.ts`, `test/patch.test.ts`; Modify `src/app.ts`, `.github/workflows/ci.yml` (typescript job: `sudo apt-get install -y bsdiff` before tests), `README.md` (prerequisite: `brew install bsdiff`)

**Interfaces:**
- Consumes: `loadUpdate` (Task 1)
- Produces: `getOrCreatePatch(basePath: string, targetPath: string, cacheFile: string): Promise<string>`, which returns the patch path. It runs `bsdiff base target tmp` via `execFile`, then `rename(tmp, cacheFile)`.

Asset route behaviour, when `asset` is the launch asset, the request has `a-im` containing `bsdiff`, and `expo-current-update-id` names a different existing update with the same runtime and platform: respond `226` with headers `im: bsdiff` and `expo-base-update-id: <current id>`, and the patch bytes as the body. Cache it at `<target dir>/patches/<platform>-<base id>.bsdiff`. Otherwise serve the full asset with 200. Log the patch bytes and full bytes for every 226.

- [ ] **Step 1: Write the failing tests** (fixtures: update 1 is the base, update 2 the target):
  - `patch served`: GET update 2's launch asset with `a-im: bsdiff` and `expo-current-update-id: 1111…`. Expect status 226, `im` = `bsdiff`, `expo-base-update-id` = `11111111-…`. Writing the body to a file and running `bspatch base out patch` produces bytes equal to update 2's bundle.
  - `unknown base → full asset`: `expo-current-update-id: 99999999-9999-4999-8999-999999999999` returns 200, no `im` header, and the full bytes.
  - `non-launch asset → full asset`: the `.png` with `a-im` returns 200 and the full bytes.
  - `same id → full asset`: current = target returns 200.
  - `concurrent requests`: `Promise.all` of two identical patch requests both return 226 with identical bodies that apply correctly.
- [ ] **Step 2: Run tests.** Expected: FAIL. If `bsdiff` isn't on the PATH, run `brew install bsdiff` first; the failure must be the missing feature, not the missing tool.
- [ ] **Step 3: Implement.** Use a per-cache-file in-flight `Map<string, Promise<string>>` so concurrent requests share one generation.
- [ ] **Step 4: Run tests.** Expected: pass. Then run the root `pnpm test`, which must still pass.
- [ ] **Step 5: Commit** `feat(poc-1): bsdiff patches for the launch asset (A-IM/226)`.

### Task 5: Three POC apps (SDK 58, 57, 56), release builds that reach the server

**Files:** Create `poc/expo-apps/sdk-58`, `sdk-57`, `sdk-56` (npm-managed; each has its own `package-lock.json`), `poc/expo-apps/README.md`; Modify `.gitignore` (`poc/expo-apps/*/android`, `poc/expo-apps/*/ios`), `.prettierignore` (`poc/expo-apps`)

**Per app:**
- Create it with `npx create-expo-app@latest poc/expo-apps/sdk-NN --template blank-typescript@sdk-NN --no-install`, then run `npm install` inside it. It's not a pnpm workspace member, and you shouldn't add it to `pnpm-workspace.yaml`.
- Run `npx expo install expo-updates expo-build-properties`.
- Use `app.config.ts` (replacing `app.json` values):
  - `name: "OTA POC SDK NN"`, `slug: "ota-poc-sdkNN"`, iOS `bundleIdentifier` and Android `package` both `dev.ota.poc.sdkNN`
  - `runtimeVersion: "poc-1"`
  - `updates`:
    - `url: \`http://${process.env.OTA_POC_HOST}:4100/api/manifest\``. Throw at config time if `OTA_POC_HOST` is unset. The Mac LAN IP comes from `ipconfig getifaddr en0`.
    - `enabled: true`, `checkAutomatically: "ON_LOAD"`, `fallbackToCacheTimeout: 0`
    - `codeSigningCertificate: "../../expo-server/keys/certificate.pem"`, `codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" }`
  - Plugin `["expo-build-properties", { android: { usesCleartextTraffic: true } }]`
  - `ios.infoPlist.NSAppTransportSecurity: { NSAllowsArbitraryLoads: true }`. This is POC only: the server runs plain HTTP on the LAN.
- `App.tsx` shows exactly three lines, so the experiments can read the screen:
  - `BUNDLE: <LABEL>`, with `const LABEL = 'embedded'` at the top of the file
  - `UPDATE: <Updates.updateId ?? 'none'>`
  - `EMBEDDED: <String(Updates.isEmbeddedLaunch)>`

- [ ] **Step 1:** Create and configure all three apps as above. If a template for SDK 57 or 56 isn't published, use the oldest two published SDKs below 58 and ledger the versions used.
- [ ] **Step 2:** `npx expo-doctor` in each must report no failed checks, or ledger any failure that's caused by the POC config.
- [ ] **Step 3:** Start the server with `OTA_POC_BASE_URL=http://$(ipconfig getifaddr en0):4100 pnpm --filter @ota/poc-expo-server start`, using `updates/` as data. Then, for each app, **one at a time**:
  - Android: `OTA_POC_HOST=… npx expo run:android --variant release`
  - iOS: `OTA_POC_HOST=… npx expo run:ios --configuration Release`

  Expected: the screen shows `BUNDLE: embedded`, `EMBEDDED: true`, and the server log shows a GET `/api/manifest` from each platform.
- [ ] **Step 4: Commit** `feat(poc-1): SDK 58/57/56 POC apps wired to the POC server`. Commit the apps' source, `app.config.ts` and lockfiles; no native folders.

### Task 6: Run experiments E1–E6 on every app × platform

**Files:** Create `docs/research/poc/poc-1-runbook.md` (exact steps below, so the experiments can be repeated) and `docs/research/poc/poc-1-results.csv` (`sdk,platform,experiment,result,evidence`)

"Relaunch" means kill the app, then cold start it. expo-updates downloads an update during one launch and runs it on the next, so "relaunch twice" is the normal way to see an update. Evidence is a screenshot or the screen text, plus the matching server log lines, plus client logs where relevant (`adb logcat -s ExpoUpdates` / `xcrun simctl spawn booted log stream --predicate 'subsystem CONTAINS "expo"'`).

Run this sequence per app × platform, starting from a fresh install with an empty `updates/poc-1`:
- **E1 (install):** set `LABEL = 'v2'`, run `scripts/publish.sh <app>`, relaunch twice. Pass: `BUNDLE: v2`, `EMBEDDED: false`.
- **E3 (patch):** set `LABEL = 'v3'`, publish, relaunch twice. Pass: the server logged `226` for the launch asset with `expo-base-update-id` = v2's id, and the screen shows `BUNDLE: v3`. Record the patch bytes and full bytes. If the SDK never sends `A-IM`, record "no patch support in this SDK" (a finding, not a server failure).
- **E2 (tamper):** set `state.json` to `{"tamperSignature":true}`, set `LABEL = 'v4'`, publish, relaunch twice. Pass: the screen still shows `BUNDLE: v3`, and the client log shows a code-signing or signature error. Then set `state.json` to `{}`.
- **E5 (crash recovery):** set `LABEL = 'v5-crash'` and add `throw new Error('poc crash')` at module top level, then publish and relaunch up to 3 times. Pass: the app ends on `BUNDLE: v3` or v4 (the last good one), and the client log shows error recovery rolling back. Record how many crashes the user would see. Then remove the throw.
- **E4 (rollback):** set `state.json` to `{"rollBackToEmbedded":true}` and relaunch twice. Pass: `BUNDLE: embedded`, `EMBEDDED: true`. Then set `state.json` to `{}`.
- **E6 (server down):** publish v6, relaunch twice so v6 is running, stop the server, relaunch. Pass: the app launches within normal time showing `BUNDLE: v6`.

- [ ] **Step 1:** Write the runbook from the sequence above.
- [ ] **Step 2:** Run it for SDK 58 on Android, then SDK 58 iOS, 57 Android, 57 iOS, 56 Android and 56 iOS, one build at a time. Append one CSV row per experiment (36 rows). Put a short pointer to the evidence (screenshot path or log excerpt) in the `evidence` column, and store screenshots under `docs/research/poc/poc-1-evidence/`.
- [ ] **Step 3:** For any fail, check first whether the server is at fault, using `superpowers:systematic-debugging`. If a fix is needed, make it test-first in `poc/expo-server`, rerun the affected cells, and ledger it. A client-side limit that can't be fixed without forking stays a FAIL with its explanation.
- [ ] **Step 4: Commit** `docs(poc-1): runbook and experiment results`.

### Task 7: Results write-up and roadmap update

**Files:** Create `docs/research/poc/poc-1-expo-update-server.md`; Modify `docs/ROADMAP.md` (Phase 1 table: add an "Outcome" note under POC 1 linking the write-up)

The write-up sections are:
1. **Verdict** (one paragraph): pass, partial or fail against each of the 4 spec criteria.
2. **Test matrix** (from the CSV).
3. **Patch sizes:** full against patch bytes per SDK and platform, with the saving in %.
4. **Undocumented behaviour we depend on:** the bsdiff extension and anything else found. For each, give the source file and line and the SDK versions seen.
5. **What surprised us.**
6. **Implications for the Phase 2 MVP**, including the minimum Expo SDK we can support.
7. **Open questions.**

- [ ] **Step 1:** Write it. Every claim cites a CSV row, a log excerpt or a source line.
- [ ] **Step 2:** Run the root suite with `pnpm lint && pnpm typecheck && pnpm test`. Expected: all pass.
- [ ] **Step 3: Commit** `docs(poc-1): results write-up and roadmap outcome`.

## POC 1 exit check

- The server tests pass in CI, including the apt-installed `bsdiff`.
- `docs/research/poc/poc-1-results.csv` has 36 rows, and every FAIL has an explanation.
- The write-up states a clear verdict for each of the 4 spec criteria.
