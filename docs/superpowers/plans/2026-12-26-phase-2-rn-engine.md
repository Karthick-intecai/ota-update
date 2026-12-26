# Phase 2.5 React Native Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bare React Native app with the OTA SDK installs, rolls back and refuses replayed releases from `server/`, driven by `ota` commands, without bricking.

**Architecture:** One new public device route on the server (`/v1/native/:appId/manifest`) relays the customer-signed native-v1 bytes. The POC 2 Kotlin/Swift engines move to that route, add a per-(app, runtime) sequence high-water mark, and decide the launch bundle once per process when React Native asks for it. The CLI prints and checks the native config values.

**Tech Stack:** NestJS/Fastify + Drizzle (server), Kotlin + JUnit (sdk/android), Swift + XCTest via SwiftPM (sdk/ios), TypeScript (sdk/react-native, cli), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-phase-2-rn-engine-design.md` (§6.6 holds binding builder-check answers)

## Global Constraints

- Device route: `GET /v1/native/:appId/manifest?platform=&runtimeVersion=&channel=&deviceId=&currentUpdateId=`; `platform` ∈ `android|ios`; `runtimeVersion` 1–255 chars; `deviceId` 1–128 chars; `channel` = `<env>` or `<env>/<channel>`, default `production/default`.
- Replies: 204 no body (no update); 200 `application/json` `{"kind":"release"|"rollback","payload":"<b64 stored bytes>","signature":"<b64>","keyId":"<id>"}`; all with `cache-control: private, max-age=0`.
- The server relays stored signed bytes and signs nothing. Expo replies must not change.
- Device routes: public, same per-IP and per-device limiters as `/v1/expo`, `device_resolve_app`, then forced RLS.
- Engine config keys: Android `dev.ota.serverUrl`, `dev.ota.appId`, `dev.ota.channel` (optional, default `production`), `dev.ota.runtimeVersion`, `dev.ota.publicKey`; iOS `OTAServerURL`, `OTAAppId`, `OTAChannel`, `OTARuntimeVersion`, `OTAPublicKey`. Public key = base64 of the 32 raw Ed25519 bytes.
- `highestSequence` is scoped to (appId, runtimeVersion), starts at 0, resets when either changes. Accept a release/rollback only if `sequence > highestSequence`; a rollback with `sequence == highestSequence` already applied is a quiet no-op.
- Rollback = back to the embedded bundle only (`type = rollBackToEmbedded`).
- One launch attempt per process; later bundle requests in the same process return the same choice and count nothing.
- Android 11+ (API 30): an attempt whose process exit reason is `REASON_USER_REQUESTED`, `REASON_USER_STOPPED` or `REASON_EXIT_SELF` is not unhealthy; matched by the stored pid; no record → existing behaviour.
- State store gets a new version; older (POC 2) state is discarded.
- Ed25519 stays (BouncyCastle below API 33). `keyId` is logged, never used to choose a key.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. The same rollback served on every check while on embedded → no-op, no rejection log, no state change (Task 3, Task 6 tests).
2. A server reply that is 200 but not the envelope (HTML from a proxy, missing `kind`) → check fails, app keeps running its bundle (Task 2, Task 5 tests).
3. A release signed for another platform or runtime → rejected before any download (Task 2, Task 5 tests).
4. The engine restarted mid-download, then the server now offers a rollback → rollback wins, partial files cleaned (Task 3 test).
5. `channel` config with a bad name → server 400 → engine reports `Failed`, nothing changes (Task 1 server test, Task 2 engine test).

---

### Task 1: Server device route

**Files:**
- Create: `server/src/native/native-request.ts`, `server/src/native/native.controller.ts`, `server/src/native/native.module.ts`
- Modify: `server/src/app.module.ts` (import NativeModule); `server/src/expo/expo-headers.ts` only to export the channel parser if it isn't exported
- Test: `server/test/native-manifest.test.ts`, `server/test/native-isolation.test.ts`

**Interfaces:**
- Consumes: `deviceResolveApp`, `withTenant`, `lookup()` (`server/src/deployments/lookup.ts`), `DeviceLimiters`, `limit()` from `expo.controller.ts`, the Expo channel parsing.
- Produces: `parseNativeQuery(q: Record<string, unknown>): {platform, runtimeVersion, environment, channel, deviceId, currentUpdateId?} | {error: string}`; route per Global Constraints.

- [ ] **Step 1: Write failing tests** in `native-manifest.test.ts`, modelled on `server/test/expo-manifest.test.ts` (same helpers to create org/app/key/release/deployment, but `framework: 'react-native'` and native-v1 signing with the test Ed25519 key):
  - `no deployment → 204 with no body`
  - `deployed release → 200 kind release; payload decodes to the stored description bytes; signature verifies with the app key; keyId main`
  - `rolled back → 200 kind rollback; payload is the stored rollback bytes`
  - `channel staging/beta selects that channel; default is production/default`
  - `missing platform / runtimeVersion / deviceId, or bad channel → 400`
  - `an Expo app id, or a platform the app lacks → 404`
  - `61st request from one device in a minute → 429 with retry-after`
  - `cache-control is private, max-age=0 on 200 and 204`
- [ ] **Step 2:** `cd server && npx vitest run test/native-manifest.test.ts` → FAIL (404 route not found).
- [ ] **Step 3: Implement** `parseNativeQuery` and `NativeController` (`@Controller('v1/native')`, `@Get(':appId/manifest')`, `@Public()`), reply JSON per Global Constraints.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Cross-org test** `native-isolation.test.ts`: an app id of org A queried never returns org B's release; org B's app id with A's channel name → B's data only. Run → PASS.
- [ ] **Step 6:** `cd server && pnpm lint && pnpm typecheck && npx vitest run` → exit 0. Commit `feat(server): native device route`.

### Task 2: Android engine on the native-v1 protocol

**Files:**
- Modify: `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/{OtaConfig,UpdateChecker,ManifestVerifier,Manifest,UpdateDownloader,EngineState,StateStore}.kt`
- Test: `UpdateCheckerTest.kt`, `ManifestVerifierTest.kt`, `ManifestParseTest.kt`, `StateStoreTest.kt`, `Vectors.kt`, `TestServer.kt`

**Interfaces:**
- Produces: `OtaConfig(serverUrl, appId, channel = "production", runtimeVersion, publicKey, platform = "android")`; `EngineState.deviceId: String?` (generated with `UUID.randomUUID()` on first check, persisted); `Manifest.sequence: Long`, `ManifestFile.url: String`; `Verified.Update(manifest)`, `Verified.RollBackToEmbedded(sequence: Long)`.

- [ ] **Step 1: Failing tests**:
  - `check calls /v1/native/<appId>/manifest with platform, runtimeVersion, channel, deviceId, and currentUpdateId only when running an update`
  - `deviceId is created once and reused across checks and restarts`
  - `envelope kind release installs; files download from each file's signed url`
  - `envelope kind rollback applies rollBackToEmbedded`
  - `200 that isn't the envelope, unknown kind, bad base64 → Failed or Rejected; state unchanged`
  - `release for ios or another runtime → Rejected before any download`
  - `HTTP 400 → Failed; state unchanged`
  - Vectors: native-v1 payloads (`id, createdAt, runtimeVersion, platform, sequence, launchAsset{path,sha256,size,url}, assets[]`) and rollback (`type, id, sequence, commitTime, runtimeVersion, platform`) signed with the test Ed25519 key.
- [ ] **Step 2:** `cd sdk/android && ./gradlew :ota-sdk:test` → FAIL.
- [ ] **Step 3: Implement**. `OtaConfig.fromContext` reads the new keys (missing `dev.ota.appId` → error naming it). Downloader takes each file's `url` from the verified manifest.
- [ ] **Step 4:** same command → PASS; `./gradlew ktlintCheck` → PASS. Commit `feat(sdk-android): native-v1 protocol`.

### Task 3: Android replay protection

**Files:**
- Modify: `EngineState.kt`, `StateStore.kt`, `UpdateChecker.kt`
- Test: `UpdateCheckerTest.kt`, `StateStoreTest.kt`

**Interfaces:**
- Produces: `EngineState.highestSequence: Long` (0), `EngineState.sequenceScope: String?` (`"$appId\n$runtimeVersion"`), `EngineState.rolledBackSequence: Long?` replacing `rolledBackAtMillis`; state JSON `"version": 2`.

- [ ] **Step 1: Failing tests**:
  - `release with sequence <= highestSequence → Rejected("replay …"); nothing downloaded`
  - `accepting release 5 sets highestSequence 5; release 7 then accepted`
  - `rollback 6 after release 5 → embedded; highestSequence 6`
  - `the same rollback 6 again → NoUpdate, no rejection, state unchanged`
  - `rollback 4 after release 5 → Rejected replay`
  - `scope change (other appId or runtime) resets highestSequence to 0`
  - `state file without version 2 is discarded → EngineState.EMPTY`
  - `restart after a partial download, server now offers rollback → rollback applied, partial update dir removed`
- [ ] **Step 2:** `./gradlew :ota-sdk:test` → FAIL.
- [ ] **Step 3: Implement** the checks in `UpdateChecker` before any download; write state atomically as today.
- [ ] **Step 4:** PASS + ktlint. Commit `feat(sdk-android): sequence replay protection`.

### Task 4: Android launch hardening

**Files:**
- Modify: `OtaEngine.kt`, `LaunchDecider.kt`, `EngineState.kt` (`PendingLaunch.pid: Int?`)
- Create: `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/ExitReasons.kt`
- Test: `LaunchDeciderTest.kt`, `ExitReasonsTest.kt`, `OtaSdkTest.kt`

**Interfaces:**
- Produces: `fun interface ExitReasonSource { fun reasonFor(pid: Int): Int? }` (real impl uses `ActivityManager.getHistoricalProcessExitReasons(packageName, 0, 16)` on API ≥ 30, else returns null); `ExitReasons.isBenign(reason: Int): Boolean` true only for `REASON_USER_REQUESTED`, `REASON_USER_STOPPED`, `REASON_EXIT_SELF`; `LaunchDecider.decide(..., previousExitBenign: Boolean)`.

- [ ] **Step 1: Failing tests**:
  - `pending attempt whose pid exited benignly is not counted unhealthy`
  - `crash, native crash, ANR, or no record → counted as before`
  - `launchBundlePath twice in one process → same path; attempt counted once`
- [ ] **Step 2:** `./gradlew :ota-sdk:test` → FAIL.
- [ ] **Step 3: Implement**: store `Process.myPid()` in `PendingLaunch.pid`; memoize the decision per process in `OtaEngine`.
- [ ] **Step 4:** PASS + ktlint. Commit `feat(sdk-android): launch hardening`.

### Task 5: iOS engine on the native-v1 protocol

**Files:**
- Modify: `sdk/ios/Sources/OTASDK/{OTAConfig,UpdateChecker,ManifestVerifier,Manifest,UpdateDownloader,EngineState,StateStore}.swift`
- Test: matching files in `sdk/ios/Tests/OTASDKTests/` (`Vectors.swift`, `StubServer.swift`)

**Interfaces:** Swift mirrors of Task 2 (`OTAConfig.appId`, `.channel` default `"production"`, `EngineState.deviceId` via `UUID().uuidString`, `Manifest.sequence: Int64`, file `url`).

- [ ] **Step 1:** Failing tests: the same 7 cases as Task 2, Swift-named (`testCheckURLHasNativeQuery`, `testDeviceIdPersists`, `testReleaseEnvelopeInstallsFromSignedUrls`, `testRollbackEnvelope`, `testMalformedEnvelopeLeavesStateUnchanged`, `testWrongPlatformOrRuntimeRejectedBeforeDownload`, `testHTTP400IsFailed`).
- [ ] **Step 2:** `cd sdk/ios && swift test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `swift test` → PASS. Commit `feat(sdk-ios): native-v1 protocol`.

### Task 6: iOS replay protection and once-per-process launch

**Files:** `EngineState.swift`, `StateStore.swift`, `UpdateChecker.swift`, `OTAEngine.swift`; tests alongside.

- [ ] **Step 1:** Failing tests: the 8 cases of Task 3, plus `testBundleURLTwiceCountsOneAttempt`.
- [ ] **Step 2:** `swift test` → FAIL.
- [ ] **Step 3:** Implement (same field names as Task 3; state `"version": 2`).
- [ ] **Step 4:** `swift test` → PASS. Commit `feat(sdk-ios): replay protection, one attempt per process`.

### Task 7: React Native wrapper and demo app wiring

**Files:**
- Modify: `examples/rn-app/android/app/src/main/java/dev/ota/example/rn/MainApplication.kt` (remove the `onCreate` read of `otaBundlePath`; the decision happens when `reactHost` is first built), `examples/rn-app/android/app/src/main/AndroidManifest.xml` and `build.gradle` (add `dev.ota.appId` = `${otaAppId}`, `dev.ota.channel`; runtime value from a Gradle property), `examples/rn-app/ios/*/Info.plist` (`OTAAppId`, `OTAChannel` from build settings), `examples/rn-app/ios/*/AppDelegate.swift`, `examples/rn-app/App.tsx` (call `markHealthy()` once the first screen has rendered), `sdk/react-native/src/*` only if its native module names change.
- Test: `sdk/react-native/test/*` (existing), builds.

- [ ] **Step 1:** Failing test in `sdk/react-native/test`: `markHealthy is exported and calls the native module once`. Run `pnpm --filter @ota/react-native test` → FAIL only if missing; otherwise record "already covered" in the ledger.
- [ ] **Step 2:** Wire the demo app. Verify: `cd examples/rn-app/android && ./gradlew assembleRelease -PotaServerUrl=http://localhost:4000 -PotaAppId=app_test -PotaPublicKey=<32-byte b64> -PotaRuntimeVersion=1.0.0` → BUILD SUCCESSFUL; `xcodebuild -workspace examples/rn-app/ios/*.xcworkspace -scheme <app> -configuration Release -sdk iphonesimulator build` → BUILD SUCCEEDED.
- [ ] **Step 3:** Commit `feat(rn-app): wire the SDK to the native route`.

### Task 8: CLI values and doctor for React Native

**Files:**
- Create: `cli/src/core/native-config.ts`
- Modify: `cli/src/commands/init.ts`, `cli/src/commands/keys.ts`, `cli/src/doctor/project.ts`
- Test: `cli/test/native-config.test.ts`, `cli/test/init.test.ts`, `cli/test/keys.test.ts`, `cli/test/doctor-project.test.ts`

**Interfaces:**
- Produces: `rawEd25519Base64(publicPem: string): string` (last 32 bytes of the SPKI DER); `nativeValues({server, appId, channel, runtimeVersion, publicKey?}): {android: string, ios: string}` (the `<meta-data>` lines and Info.plist `<key>/<string>` pairs).

- [ ] **Step 1: Failing tests**:
  - `rawEd25519Base64 of a generated key is 44 chars and verifies a signature as a raw key`
  - `ota init on a React Native app prints the 5 Android meta-data lines and 5 Info.plist keys (publicKey line only if the key exists)`
  - `ota keys init on React Native prints the dev.ota.publicKey value`
  - `doctor: matching AndroidManifest values ✓; a different appId ✗ with the expected value; ${otaAppId} → "set at build time, not checked"`
  - `doctor: Info.plist $(OTA_APP_ID) → "set at build time, not checked"`
- [ ] **Step 2:** `cd cli && npx vitest run` → FAIL.
- [ ] **Step 3:** Implement. Doctor reads only `android/app/src/main/AndroidManifest.xml` and the main `ios/<target>/Info.plist`.
- [ ] **Step 4:** `npx vitest run && pnpm lint && pnpm typecheck` → exit 0. Commit `feat(cli): React Native config values and doctor checks`.

### Task 9: Device runs R0–R4

**Files:**
- Create: `poc/rn-e2e/run.sh` (Android), `poc/rn-e2e/run-ios.sh`, `poc/rn-e2e/replay-proxy.ts`, reuse `poc/expo-e2e/session.ts`
- Evidence: `docs/research/poc/phase-2-5-rn-e2e/`, write-up `docs/research/poc/phase-2-5-rn-e2e.md`

- [ ] **Step 1:** Script: throwaway user via `session.ts`; `ota login`; `ota init --create --platforms android,ios` in `examples/rn-app`; `ota keys init`; build with the printed values; R0 embedded → R1 `ota release --deploy production` installs → R2 `ota rollback` → embedded → R3 newer release installs → R4 the proxy (in front of `:4000`, reached via `adb reverse` / simulator localhost) serves R1's recorded reply → engine logs a replay rejection and keeps R3. Clean up `ota.json`, `keys/`, the temp config dir and the `.gitignore` change on exit.
- [ ] **Step 2:** Run on the Android emulator → `results.csv` 5/5 PASS. Run on the iOS simulator → 5/5 PASS.
- [ ] **Step 3:** Write-up with the results table. Commit `test: Phase 2.5 device runs`.

### Task 10: Shortened torture run, docs, full check

**Files:**
- Modify: `poc/rn-harness/*` (publish through `server/` with `ota release`; keep on-device faults)
- Modify: `docs/ROADMAP.md` (2.4 merged in PR #9; 2.5 status), `sdk/README.md` or `sdk/react-native/README.md` (setup with the CLI's values)
- Evidence: `docs/research/poc/phase-2-5-torture.csv`, section in the Task 9 write-up

- [ ] **Step 1:** Torture: Android emulator, about 40 runs mixed faults (`quick_kill`, crashing bundle, kill during download) → bricks = 0; false rollbacks counted and reported.
- [ ] **Step 2:** Docs.
- [ ] **Step 3:** `pnpm lint && pnpm typecheck && npx turbo run test build --force` → exit 0; `cd sdk/android && ./gradlew test ktlintCheck` → exit 0; `cd sdk/ios && swift test` → exit 0.
- [ ] **Step 4:** Commit `docs: Phase 2.5 React Native engine; torture run`.
