# POC 2: React Native Update Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove, with fault-injection evidence, that our own Kotlin + Swift update engine can update a bare React Native app without ever bricking it.

**Architecture:**
- **Server:** a throwaway Fastify server (`poc/rn-server`) serves Ed25519-signed manifests and resumable file downloads.
- **Engine:** the same state machine implemented twice, in Kotlin (`sdk/android/ota-sdk`) and Swift (`sdk/ios`), driven by one set of shared JSON test vectors. It chooses the bundle before React Native starts, downloads and verifies in the background, and rolls back on failed launches.
- **Bridge:** a TurboModule (`sdk/react-native`) wires the engine into `examples/rn-app`.
- **Harness:** committed scripts run the goal experiments and the 250-runs-per-platform torture test.

**Tech Stack:** Node 24 + TypeScript (type stripping) + Fastify 5 + Vitest; Kotlin (AGP 9.5.3, JUnit 4, okhttp `mockwebserver` test-only, BouncyCastle `bcprov-jdk18on` for API < 33); Swift 5.9 + CryptoKit + XCTest; React Native 0.89.1 TurboModule/Codegen; bash + `adb` + `xcrun simctl`.

**Spec:** `docs/superpowers/specs/2026-12-23-poc-2-rn-update-engine-design.md`

## Global Constraints

- RN app: `examples/rn-app`, React Native 0.89.1, Hermes, New Architecture, **release builds** for every experiment.
- Android `minSdk` 24; iOS 15.1 (app), `.iOS(.v15)` (package).
- Ed25519: iOS CryptoKit `Curve25519.Signing`; Android platform `Signature("Ed25519")` on API ≥ 33, BouncyCastle on API 24–32. No hand-written crypto.
- **Built-in bundle:** never modified or deleted.
- **Nothing unverified runs:** signature and every SHA-256 are checked at install. At launch, the bundle file exists and its size matches.
- **No forking React Native and no editing `node_modules`.** The only hooks are `getDefaultReactHost(jsBundleFilePath=)` and `SceneDelegate.bundleURL()`.
- **Fault points:** compiled only when Gradle property `otaFaultInjection=true` (Android `BuildConfig.OTA_FAULT_INJECTION`) or Swift condition `OTA_FAULT_INJECTION` (iOS) is set. Default off.
- **Tamper tests use server switches only.** There's no client switch.
- **Runtime version:** `poc-2`. Signing key id: `main`. The private key is git-ignored at `poc/rn-server/keys/private-key.pem`.
- **Rollback thresholds (exact, not tunable):**
  - 1 handler-recorded failure: roll back on the next launch.
  - 2 started-but-unhealthy launches: roll back on the 3rd launch.
- **Health:** `markHealthy()`, or 10 s after the bundle starts with no fatal error.
- **`badIds`:** only crashed updates go in. Signature or hash failures delete the download and don't mark the id bad. A file that fails its hash is never resumed.
- **Server rollback directive:** sets current to built-in, clears lastGood, stores `rolledBackAt`. Updates with `createdAt <= rolledBackAt` are ignored.
- **App build change** (Android `versionCode`+`versionName`, iOS `CFBundleVersion`+`CFBundleShortVersionString`): discard all updates and the state.
- **Torture runs:** Android 125 runs on API 37 plus 125 on API 30; iOS 250 runs on the iPhone 17 Pro simulator. Every fault type gets at least 20 runs per platform. App data is wiped every 25 iterations.
- **Brick:** no rendered screen within 3 cold launches after the fault launch.
- **Evidence:** every claim in the write-up is traceable to committed CSVs or logs (`docs/research/poc/poc-2-*`).

## Review Focus

1. **`state.json` is empty, truncated, invalid JSON or unreadable:** the launch decision returns built-in and never throws. Test in Tasks 3 and 5.
2. **The current update's bundle file is missing or the wrong size:** fall back to lastGood, then to built-in. Test in Tasks 3 and 5.
3. **The manifest is for the other platform or runtime, is older than the running update, or has `createdAt <= rolledBackAt`:** ignored, nothing downloaded. Test in Tasks 4 and 6.
4. **The server ignores `Range` (sends `200` full instead of `206`), or returns HTML or garbage:** the download restarts cleanly or fails without corrupting anything. Test in Tasks 4 and 6.
5. **A write fails mid-download or mid-state-write (disk full or a read-only folder):** the previous state stays intact and the next launch runs the previous bundle. Test in Tasks 4 and 6.

---

### Task 1: Server core, signing and shared test vectors

**Files:**
- Create:
  - `poc/rn-server/` (package `@ota/poc-rn-server`, same `package.json`/`tsconfig.json` pattern as `poc/expo-server`)
  - `src/{types,store,manifest,sign,app,main}.ts`
  - `scripts/gen-keys.sh`, `scripts/gen-vectors.ts`
  - `keys/public-key.pem`; `keys/private-key.pem` is ignored
  - `test/fixtures/updates/poc-2/...`
  - `sdk/test-vectors/{ed25519-rfc8032.json,manifests.json,README.md}`
- Modify: `pnpm-workspace.yaml`, `.gitignore`
- Test: `poc/rn-server/test/manifest.test.ts`

**Interfaces:**
- Produces, over HTTP:
  - `GET /api/manifest?platform=&runtimeVersion=&currentUpdateId=` returns one of:
    - `200 {kind:"update"|"directive", payload:<b64 bytes>, signature:<b64>, keyId:"main"}`
    - `204` when there's no newer update, or when current == latest
    - `400` for a bad platform or runtime
  - `GET /api/assets?runtimeVersion=&updateId=&platform=&path=` is Task 2.
- Produces, on disk: `updates/<rv>/<id>/{manifest.json(payload bytes), files...}` plus `state.json`.
- Produces, payload JSON: `{id, createdAt, runtimeVersion, platform, launchAsset:{path,sha256(hex),size}, assets:[...]}` and directive `{type:"rollBackToEmbedded", createdAt}`.
- Produces: `sdk/test-vectors/manifests.json`: `{publicKeyB64, cases:[{name, payloadB64, signatureB64, platform, runtimeVersion, expect:"update"|"directive"|"reject"}]}`, signed with a committed **test-only** seed. The README says it's test-only.

- [ ] **Step 1:** Write `test/manifest.test.ts`:
  - `returns 204 when current is latest`
  - `returns signed update envelope verifying with keys/public-key.pem` (verify via `crypto.verify(null, payload, publicKey, sig)`)
  - `400 on platform=web`
  - `400 on missing runtimeVersion`
  - `204 for unknown runtime`
  - `state.rollBackToEmbedded returns kind:"directive" with type rollBackToEmbedded`
  - `state.tamperSignature returns a signature that fails verify`
- [ ] **Step 2:** Run `pnpm --filter @ota/poc-rn-server test`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `buildApp({updatesDir, privateKeyPem, logger?})` in `src/app.ts`.
  - Sign with `crypto.sign(null, payloadBytes, ed25519PrivateKey)`.
  - "Latest" is the greatest `createdAt` for the `(runtime, platform)` pair.
  - Reuse POC 1's `SAFE_SEGMENT` path guard.
  - `gen-keys.sh` uses `openssl genpkey -algorithm ed25519`.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5:** Write `gen-vectors.ts`. It emits `manifests.json` with these cases, all from fixed bytes:
  - `valid-android`, `valid-ios`, `directive`
  - `bad-signature`
  - `payload-modified-after-signing`
  - `wrong-key`
  - `wrong-platform` (signed, expect reject), `wrong-runtime` (signed, expect reject)
  - `not-json` (signed garbage, expect reject)

  It also copies RFC 8032 §7.1 tests 1–3 into `ed25519-rfc8032.json`. Add a test, `vectors are reproducible`: regenerating and diffing gives no change.
- [ ] **Step 6:** Run `pnpm --filter @ota/poc-rn-server test lint typecheck`. Expected: PASS.
- [ ] **Step 7:** Commit: `feat(poc-2): rn-server manifest signing and shared test vectors`.

### Task 2: Server assets, switches and publish script

**Files:**
- Modify: `poc/rn-server/src/app.ts`
- Create:
  - `poc/rn-server/scripts/publish.sh`, `src/publish.ts`
  - `examples/rn-app/src/otaLabel.ts` (exports `LABEL`, `CRASH`)
  - `examples/rn-app/src/assets/logo-a.png`, `logo-b.png`
- Test: `poc/rn-server/test/assets.test.ts`, `test/publish.test.ts`

**Interfaces:**
- Consumes: Task 1's store and update layout.
- Produces: `GET /api/assets` with `Range: bytes=N-` returning `206` with a `Content-Range` header. Without `Range` it returns `200`. Only files listed in the manifest are served.
- Produces: `state.json` switches:
  - `tamperFileHash`: serve the file with one byte flipped
  - `truncateDownloads`: close after half the bytes
  - `throttleBytesPerSec: number`
  - `ignoreRange`: always send 200 full
  - `faultPoint: string|null`: served at `GET /api/poc/fault` as `{point}`
- Produces: `publish.sh <label> [--crash] [--logo a|b] [--platform android|ios|both]` creates a new update folder with a fresh UUID and `createdAt = now`.
- Produces: `src/publish.ts` `republish(updatesDir, sourceUpdateId): newId`. It re-signs an existing built update under a new id and `createdAt`, without Metro. The torture harness uses it.

- [ ] **Step 1:** Write tests:
  - `range request returns 206 with tail bytes`
  - `ignoreRange returns 200 full body`
  - `traversal path=../../keys/private-key.pem → 404`
  - `unlisted file → 404`
  - `tamperFileHash body sha256 differs from manifest`
  - `truncateDownloads sends fewer bytes than size`
  - `republish creates new id with newer createdAt and identical file hashes`
  - `publish.ts writes manifest whose sha256/size match files` (from a fixture export dir)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Notes:
  - **publish.sh order:**
    1. write `src/otaLabel.ts`
    2. `npx react-native bundle --platform <p> --dev false --minify false --entry-file index.js --bundle-output <tmp>/<bundle> --assets-dest <tmp>` (`<bundle>` is `index.android.bundle` or `main.jsbundle`)
    3. Hermes compile: `<hermesc> -emit-binary -O -out <bundle> <tmp js>`. The `hermesc` must be the copy the app's `react-native` resolves: `node -p "require.resolve('hermes-compiler/package.json',{paths:[require.resolve('react-native/package.json')]})"`.
    4. run `node src/publish.ts`
    5. restore `otaLabel.ts` to `LABEL='embedded'`, `CRASH=false`
  - **The app reads `LABEL`/`CRASH` from `src/otaLabel.ts`.** The logo `require` points at `logo-a.png` or `logo-b.png`, chosen by an exported `LOGO` constant written into the same file.
- [ ] **Step 4:** Run the server tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(poc-2): rn-server assets with Range, test switches, publish script`.

### Task 3: Kotlin engine core: verification, state, launch decision

**Files:**
- Create in `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/`:
  - `Manifest.kt`, `Ed25519.kt`, `ManifestVerifier.kt`
  - `EngineState.kt`, `StateStore.kt`, `LaunchDecider.kt`
- Modify: `sdk/android/ota-sdk/build.gradle.kts`. Add deps `org.bouncycastle:bcprov-jdk18on`, `org.json` (test), and a test resource dir `../../test-vectors`.
- Test: `src/test/kotlin/dev/ota/sdk/{ManifestVerifierTest,StateStoreTest,LaunchDeciderTest}.kt`

**Interfaces:**
- Produces:
  - `data class ManifestFile(val path: String, val sha256: String, val size: Long)`
  - `data class Manifest(val id: String, val createdAt: Instant, val runtimeVersion: String, val platform: String, val launchAsset: ManifestFile, val assets: List<ManifestFile>)`
  - `sealed interface Verified { data class Update(val manifest: Manifest) : Verified; data class RollBackToEmbedded(val createdAt: Instant) : Verified }`
  - `class VerificationException(msg: String) : Exception(msg)`
  - `object ManifestVerifier { fun verify(payload: ByteArray, signature: ByteArray, publicKey: ByteArray, platform: String, runtimeVersion: String): Verified }`. It throws `VerificationException` on any failure.
  - `interface Ed25519 { fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean }`
    - `object Ed25519s { fun forSdk(sdkInt: Int): Ed25519 }`: `PlatformEd25519` for API ≥ 33, `BouncyCastleEd25519` otherwise. JVM tests exercise both.
  - `data class PendingLaunch(val id: String, val startedUnhealthy: Int, val handlerFailed: Boolean)`
  - `data class EngineState(val current: String?, val lastGood: String?, val pending: PendingLaunch?, val badIds: Set<String>, val rolledBackAt: Instant?, val binaryId: String?) { companion object { val EMPTY } }`
  - `class StateStore(val otaDir: File) { fun read(): EngineState; fun write(state: EngineState) }`
    - `read` never throws: missing or corrupt means `EMPTY`.
    - `write` goes temp file, then `FileOutputStream.fd.sync()`, then `renameTo`.
  - `data class LaunchDecision(val bundlePath: String?, val updateId: String?, val newState: EngineState)`
  - `object LaunchDecider { fun decide(state: EngineState, binaryId: String, updatesDir: File, readManifest: (String) -> Manifest?): LaunchDecision }`
    - Pure apart from `File.exists`/`length`.
    - **Algorithm:**
      1. binary mismatch: `EMPTY` with `binaryId` set, and the caller wipes `updates/`
      2. if `pending?.id == current` and (`handlerFailed` or `startedUnhealthy >= 2`): add `current` to `badIds`, `current = lastGood`, `pending = null`
      3. candidate = `current`; if its file is missing or the wrong size, try `lastGood`, else built-in
      4. if candidate != lastGood (unproven): `pending = PendingLaunch(candidate, prev+1 if same id else 1, false)`

      `startedUnhealthy` counts launches started, and it's reset when healthy. So two dead launches give 2, and the 3rd decision rolls back.

- [ ] **Step 1:** Write the tests. All vector-driven tests load `sdk/test-vectors/*.json`.
  - `ManifestVerifierTest`: every `manifests.json` case gives the expected result; the RFC 8032 vectors pass on both `PlatformEd25519` (skip with `Assume` if the JVM lacks Ed25519) and `BouncyCastleEd25519`.
  - `StateStoreTest`:
    - `missing file → EMPTY`
    - `zero-length → EMPTY`
    - `truncated JSON → EMPTY`
    - `garbage bytes → EMPTY`
    - `round trip`
    - `write leaves no temp file`
    - `write into read-only dir throws IOException and old file unchanged`
  - `LaunchDeciderTest`:
    - `fresh install → built-in`
    - `current proven → its path`
    - `first launch of new update sets pending=1`
    - `second start → 2`
    - `third start rolls back to lastGood and marks bad`
    - `handlerFailed rolls back on next launch`
    - `rollback with no lastGood → built-in`
    - `missing bundle → lastGood`
    - `size mismatch → built-in when no lastGood`
    - `binary change → EMPTY`
    - `bad id never launched`
- [ ] **Step 2:** Run `cd sdk/android && ./gradlew :ota-sdk:test`. Expected: FAIL (unresolved references).
- [ ] **Step 3:** Implement the files above to these signatures.
- [ ] **Step 4:** Run `./gradlew :ota-sdk:test ktlintCheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(poc-2): kotlin engine verification, state store, launch decision`.

### Task 4: Kotlin engine: download, install, directive, facade

**Files:**
- Create in `.../dev/ota/sdk/`:
  - `HttpFetcher.kt` (an `HttpURLConnection` implementation)
  - `UpdateDownloader.kt`, `UpdateChecker.kt`
  - `OtaConfig.kt`, `OtaEngine.kt`, `FaultPoints.kt`
- Modify: `build.gradle.kts`. Add `buildConfigField("boolean","OTA_FAULT_INJECTION", project.findProperty("otaFaultInjection")?.toString() ?: "false")`, `buildFeatures.buildConfig = true`, and test dep `com.squareup.okhttp3:mockwebserver`.
- Test: `src/test/kotlin/dev/ota/sdk/{UpdateDownloaderTest,UpdateCheckerTest}.kt`

**Interfaces:**
- Consumes: Task 3 (all of it); Task 1/2 HTTP API.
- Produces:
  - `data class OtaConfig(val serverUrl: String, val runtimeVersion: String, val publicKey: ByteArray, val platform: String = "android")`, read from AndroidManifest `<meta-data>` `dev.ota.serverUrl`, `dev.ota.runtimeVersion`, `dev.ota.publicKey` (base64 raw 32-byte key).
  - `class UpdateDownloader(fetcher: HttpFetcher, otaDir: File) { fun download(m: Manifest, assetUrl: (ManifestFile) -> String): File }`
    - Resumes a partial file with `Range`. If it gets `200` instead of `206`, it truncates and restarts.
    - It checks SHA-256 per file and deletes on mismatch.
    - Finally it renames `downloads/<id>` to `updates/<id>`.
  - `class UpdateChecker(config, store: StateStore, downloader, fetcher) { fun checkAndInstall(): CheckResult }`, where `CheckResult` is one of `NoUpdate | Installed(id) | RolledBack | Rejected(reason) | Failed(error)`.
    - **Skips:** `badIds`, the current id, `createdAt <= current.createdAt`, and `createdAt <= rolledBackAt`.
    - **On install:** `current = id`, then cleanup of folders that aren't current or lastGood.
  - `object FaultPoints { fun hit(point: String) }`: a no-op unless `BuildConfig.OTA_FAULT_INJECTION`. When on, it kills its own process (`Process.killProcess(myPid())`) if `point` equals the armed point in `<otaDir>/fault-point`.
    - The armed point is fetched from `/api/poc/fault` during each check, in fault builds only.
    - Points: `AFTER_DOWNLOAD`, `AFTER_HASH_CHECK`, `BEFORE_RENAME`, `AFTER_RENAME_BEFORE_STATE`, `AFTER_STATE_WRITE`, `DURING_LAUNCH_DECISION`, `BEFORE_HEALTHY`.
  - `object OtaEngine`:
    - `fun launchBundlePath(context: Context): String?` never throws (catches `Throwable`, returns null). It records `binaryId` and the `pending` state *before* returning.
    - `fun start(context: Context)` runs a background check on a single-thread executor.
    - `fun markHealthy()`: `lastGood = current`, `pending = null`.
    - `fun recordLaunchFailure()`: synchronous; sets `handlerFailed` on the pending entry.
    - `fun currentUpdate(): Pair<String?, Boolean>`: id and `isEmbedded`.
    - It logs to tag `OTA`.

- [ ] **Step 1:** Write tests with `MockWebServer`.
  - `UpdateDownloaderTest`:
    - `downloads and verifies all files`
    - `resumes partial file with Range`
    - `server ignores Range → restarts, final file correct`
    - `hash mismatch deletes file and throws`
    - `truncated body → throws, nothing in updates/`
    - `IOException mid-write leaves updates/ untouched`
  - `UpdateCheckerTest`:
    - `installs newer update and sets current`
    - `204 → NoUpdate`
    - `tampered signature → Rejected, state unchanged`
    - `older createdAt ignored`
    - `createdAt <= rolledBackAt ignored`
    - `badId ignored`
    - `wrong platform ignored`
    - `directive → current null, lastGood null, rolledBackAt set`
    - `HTML body → Failed, state unchanged`
    - `cleanup keeps current and lastGood only`
- [ ] **Step 2:** Run `./gradlew :ota-sdk:test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `./gradlew :ota-sdk:test ktlintCheck` and `./gradlew :ota-sdk:assembleRelease -PotaFaultInjection=false`. Then confirm with `unzip -p` / `javap` that `BuildConfig.OTA_FAULT_INJECTION` is `false`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(poc-2): kotlin engine download, install, rollback directive, facade`.

### Task 5: Swift engine core: verification, state, launch decision

**Files:**
- Create in `sdk/ios/Sources/OTASDK/`: `Manifest.swift`, `ManifestVerifier.swift`, `EngineState.swift`, `StateStore.swift`, `LaunchDecider.swift`
- Modify: `sdk/ios/Package.swift`. Make test resources `../../test-vectors` available, via `.copy` of a symlinked folder or by reading through `#filePath`.
- Test: `sdk/ios/Tests/OTASDKTests/{ManifestVerifierTests,StateStoreTests,LaunchDeciderTests}.swift`

**Interfaces:**
- Produces: the same names, fields and algorithm as Task 3, in Swift:
  - `struct Manifest: Codable`, `ManifestFile`
  - `enum Verified { case update(Manifest), rollBackToEmbedded(Date) }`
  - `ManifestVerifier.verify(payload:signature:publicKey:platform:runtimeVersion:) throws -> Verified`, using CryptoKit `Curve25519.Signing.PublicKey(rawRepresentation:).isValidSignature`
  - `struct EngineState: Codable` with `.empty`
  - `StateStore(otaDir:)`, where `read()` is non-throwing and `write(_:) throws`. It writes atomically with `Data.write(options: .atomic)` and then calls `fsync` on the file.
  - `LaunchDecider.decide(state:binaryId:updatesDir:readManifest:) -> LaunchDecision`

- [ ] **Step 1:** Write the same test cases as Task 3 Step 1, with XCTest names `test<CaseName>`. The `wrong-platform` vector uses `platform: "ios"`.
- [ ] **Step 2:** Run `cd sdk/ios && swift test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `swift test`, plus `xcodebuild test -scheme OTASDK -destination 'platform=iOS Simulator,name=iPhone 17 Pro'`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(poc-2): swift engine verification, state store, launch decision`.

### Task 6: Swift engine: download, install, directive, facade

**Files:**
- Create in `sdk/ios/Sources/OTASDK/`: `UpdateDownloader.swift`, `UpdateChecker.swift`, `OTAConfig.swift`, `OTAEngine.swift`, `FaultPoints.swift`
- Test: `sdk/ios/Tests/OTASDKTests/{UpdateDownloaderTests,UpdateCheckerTests}.swift`. These use a `URLProtocol` stub, so no network is needed.

**Interfaces:**
- Produces: the same behaviour as Task 4.
  - `OTAConfig` is read from Info.plist keys `OTAServerURL`, `OTARuntimeVersion`, `OTAPublicKey`.
  - `public enum OTAEngine`:
    - `static func launchBundleURL() -> URL?`: never throws, returns nil for built-in.
    - `static func start()`
    - `static func markHealthy()`
    - `static func recordLaunchFailure()`
    - `static func currentUpdate() -> (id: String?, isEmbedded: Bool)`
  - Logs go to `os.Logger(subsystem: "dev.ota.sdk", category: "engine")`.
  - `FaultPoints.hit(_:)` is compiled under `#if OTA_FAULT_INJECTION` only and calls `exit(9)` at the armed point.
  - `binaryId` = `CFBundleVersion + "|" + CFBundleShortVersionString`.

- [ ] **Step 1:** Write the same test cases as Task 4 Step 1.
- [ ] **Step 2:** Run `swift test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `swift test`. Then build without the flag and confirm the fault code is absent: `nm` on the built product shows no `FaultPoints` kill symbol, or a test asserts `FaultPoints.isCompiledIn == false`. Expected: PASS.
- [ ] **Step 5:** Add a `swift test` step (working directory `sdk/ios`) to the `ios` job in `.github/workflows/ci.yml`, before the demo build. CI didn't run the Swift tests before this. Validate the workflow with `action-validator`.
- [ ] **Step 6:** Commit: `feat(poc-2): swift engine download, install, rollback directive, facade`.

### Task 7: React Native bridge, health and app wiring

**Files:**
- Modify/Create in `sdk/react-native/`:
  - `src/NativeOta.ts` (Codegen spec)
  - `src/index.ts`
  - `android/` (library module + `OtaModule.kt` + `OtaPackage.kt`)
  - `ios/OtaModule.mm` / `.swift`
  - `ota-react-native.podspec`
  - `react-native.config.js`
  - `package.json` (`codegenConfig`)
- Modify in `examples/rn-app/`:
  - `package.json` (dep `@ota/react-native: workspace:*` or `file:`)
  - `android/settings.gradle` (`includeBuild("../../../sdk/android")` with substitution `dev.ota:ota-sdk`)
  - `android/app/build.gradle` (meta-data placeholders from Gradle props `otaServerUrl`, `otaPublicKey`; dep on the engine)
  - `MainApplication.kt`, `AndroidManifest.xml`
  - `ios/OtaRnExample/SceneDelegate.swift`, `Info.plist`, `Podfile`
  - `index.js`, `App.tsx`
- Test: `sdk/react-native/test/index.test.ts` (Vitest, native module mocked)

**Interfaces:**
- Consumes: `OtaEngine` (Task 4) and `OTAEngine` (Task 6).
- Produces, in JS:
  - `markHealthy(): void`
  - `getCurrentUpdate(): {id: string|null, isEmbedded: boolean}`
  - `checkForUpdate(): Promise<string>` (the `CheckResult` name)
  - `installCrashHandler(): void`: wraps `ErrorUtils.getGlobalHandler()`. On `isFatal` it calls the native sync `recordLaunchFailure()`, then the previous handler.
  - `reportRendered(): void`: logs `OTA_RENDERED id=<id|embedded>` through the native log.
- Produces, native: an uncaught-exception handler that chains to the previous one and calls `recordLaunchFailure()`. The 10 s health timer starts at `start()` and calls `markHealthy()` if no failure was recorded. Before marking it calls `FaultPoints.hit("BEFORE_HEALTHY")`.
- Produces, app screen: `BUNDLE: <LABEL>`, `UPDATE: <id|embedded>`, the logo image. `App` calls `reportRendered()` in its first `useEffect`, and throws at module top level when `CRASH` is true.

- [ ] **Step 1:** Write `index.test.ts`:
  - `installCrashHandler calls recordLaunchFailure then previous handler on fatal`
  - `non-fatal does not record`
  - `getCurrentUpdate passes through native result`
- [ ] **Step 2:** Run `pnpm --filter @ota/react-native test`. Expected: FAIL.
- [ ] **Step 3:** Implement the bridge and the wiring. `MainApplication` passes `jsBundleFilePath = OtaEngine.launchBundlePath(this)` and calls `OtaEngine.start(this)` in `onCreate`. `SceneDelegate.bundleURL()`, in release, returns `OTAEngine.launchBundleURL() ?? Bundle.main.url(forResource:"main", withExtension:"jsbundle")` and calls `OTAEngine.start()`.
- [ ] **Step 4:** Run `pnpm --filter @ota/react-native test lint typecheck` and `cd examples/rn-app && npx jest`. Expected: PASS.
- [ ] **Step 5:** Smoke check (E0), on each of the Android API 37 emulator and the iPhone 17 Pro simulator:
  - Build release with `OTA host = Mac LAN IP`, `-PotaServerUrl=http://<ip>:4200` (Android) or an Info.plist build setting (iOS).
  - Launch.
  - Expected: the screen shows `BUNDLE: embedded`, `UPDATE: embedded`, logo A, and the log has `OTA_RENDERED id=embedded`.
  - Screenshots go to `docs/research/poc/poc-2-evidence/<platform>-E0.png`.
- [ ] **Step 6:** Run the root `pnpm lint && pnpm typecheck && pnpm test` and `cd sdk/android && ./gradlew test ktlintCheck`. Expected: PASS. The CI `android` job must still assemble the demo app. Check that `./gradlew assembleDebug` passes in `examples/rn-app/android`.
- [ ] **Step 7:** Commit: `feat(poc-2): RN TurboModule bridge, health handling, demo app wiring`.

### Task 8: Goal experiments (goals 1–7)

**Files:**
- Create in `poc/rn-harness/`:
  - `lib.sh`: relaunch, screenshot, read logs, server control. Ported from POC 1's scratch `poc1.sh`, committed this time.
  - `experiments.sh <android|ios>`
  - `README.md`
- Create in `docs/research/poc/`: `poc-2-runbook.md`, `poc-2-results.csv`, `poc-2-evidence/`

**Interfaces:**
- Consumes: Task 2's `publish.sh` and switches; Task 7's app and the `OTA_RENDERED` log line.
- Produces: CSV `sdk,platform,goal,result,evidence`, one row per goal × platform. That's 7 goals × 2 platforms = 14 rows.

| Experiment | Goal | Steps |
|---|---|---|
| G1 install | 1 | `publish v2`, relaunch ×2, expect `BUNDLE: v2` |
| G2 assets | 2 | `publish v3 --logo b`, expect logo B |
| G3a bad signature | 3 | `tamperSignature`, `publish v4`, stays v3, engine log `Rejected` |
| G3b bad hash | 3 | `tamperFileHash`, `publish v4b`, stays v3, log hash mismatch |
| G4 crash | 4 | `publish v5 --crash`, relaunch until `OTA_RENDERED`, expect v3 within 3 launches, log rollback |
| G5 directive | 5 | `rollBackToEmbedded`, expect embedded |
| G6 server down | 6 | stop server, relaunch, expect the last bundle rendered |
| G7 kill mid-download | 7 | `throttleBytesPerSec=20000`, `publish v6`, kill at 2 s, relaunch, expect app renders, then eventually v6 |

- [ ] **Step 1:** Write `lib.sh` and `experiments.sh` implementing the table above. Each step saves a screenshot and the log lines to `poc-2-evidence/<platform>-G*.{png,log}`.
- [ ] **Step 2:** Run `poc/rn-harness/experiments.sh android > docs/research/poc/poc-2-evidence/android-run.log`. Expected: 7 PASS rows. If any FAIL: debug with superpowers:systematic-debugging, fix the engine with a regression test, and re-run.
- [ ] **Step 3:** Same for `ios`. Expected: 7 PASS rows.
- [ ] **Step 4:** Commit: `docs(poc-2): goal experiments, runbook, results`.

### Task 9: Fault-injection torture test (goal 8)

**Files:**
- Create:
  - `poc/rn-harness/torture.sh <android|ios> <runs> <device-id>`
  - `poc/rn-harness/faults.sh` (one function per fault type)
- Create:
  - `docs/research/poc/poc-2-torture.csv`
  - `docs/research/poc/poc-2-torture-logs/` (logs for every non-PASS run, plus a 1-in-25 sample)

**Interfaces:**
- Consumes: Task 2 `republish` and switches; Task 4/6 fault points (fault builds); Task 8 `lib.sh`.
- Produces: CSV `run,platform,device,fault,detail,launches_to_render,final_bundle,rolled_back,false_rollback,brick`.

- [ ] **Step 1:** Create the API 30 emulator: `sdkmanager "system-images;android-30;google_apis;x86_64"` then `avdmanager create avd -n Api30 -k ...`. Expected: `emulator -list-avds` shows `Api30`.
- [ ] **Step 2:** Build fault-enabled release apps: Android with `-PotaFaultInjection=true`; iOS with `SWIFT_ACTIVE_COMPILATION_CONDITIONS=OTA_FAULT_INJECTION` via an env var the podspec reads.
- [ ] **Step 3:** Write `torture.sh`. Per iteration:
  1. Pick a fault uniformly from the spec's 7 types. Pick a fault point uniformly for the "exact step" type.
  2. `republish` a good update. For the crash type, use the pre-built crashing update instead.
  3. Apply the fault.
  4. Cold-launch up to 3 times, waiting 20 s for `OTA_RENDERED`.
  5. Record the bundle id rendered. It must be one of the published ids, or `embedded`.
  6. Write a CSV row.

  A good update that was rolled back without its own crash is a `false_rollback`. Every 25 runs, wipe app data: `pm clear` (Android) or uninstall + install (iOS). Make sure every fault type gets at least 20 runs.
- [ ] **Step 4:** Run `torture.sh android 125 <api37-serial>`, then `torture.sh android 125 <api30-serial>`, then `torture.sh ios 250 <udid>`, one at a time. Expected: `brick` = 0 in all 500 rows. **Any brick is a finding, not a retry.** Keep its logs, record it, then fix with a regression test and re-run the whole platform batch.
- [ ] **Step 5:** Run `awk -F, '$NF=="yes"' docs/research/poc/poc-2-torture.csv | wc -l`. Expected: `0`. Also check per-fault counts are ≥ 20 per platform.
- [ ] **Step 6:** Commit: `docs(poc-2): fault-injection torture results`.

### Task 10: Measurements, write-up, roadmap outcome

**Files:**
- Create: `docs/research/poc/poc-2-rn-update-engine.md`, `docs/research/poc/poc-2-measurements.csv`
- Modify: `docs/ROADMAP.md`

**Interfaces:**
- Consumes: every CSV and log from Tasks 7–9.

- [ ] **Step 1:** Measure and record in `poc-2-measurements.csv`:
  - **Release APK size with and without BouncyCastle:** build once with the API < 33 path stubbed. Compare `apkanalyzer apk file-size`.
  - **Cold start:** built-in with the engine vs without. Use `am start -W` `TotalTime` ×10 (Android) and the simctl launch-to-`OTA_RENDERED` log timestamp ×10 (iOS). Take medians.
  - **Update check time and one full-bundle download time:** from engine logs.
- [ ] **Step 2:** Write `poc-2-rn-update-engine.md`. It covers:
  - the verdict per goal 1–8
  - the 14-row matrix
  - the torture summary per fault type × platform: runs, rollbacks, false rollbacks, bricks
  - the measurements
  - surprises
  - MVP implications, including the false-rollback rate and options
  - open questions

  Every number links to a committed CSV.
- [ ] **Step 3:** Add a POC 2 outcome note under the Phase 1 table in `docs/ROADMAP.md`: **GO** (bare RN in the MVP) if goal 8 has 0 bricks, otherwise **NO-GO** (MVP Expo-only).
- [ ] **Step 4:** Run the root `pnpm lint && pnpm typecheck && pnpm test`, `cd sdk/android && ./gradlew test ktlintCheck`, and `cd sdk/ios && swift test`. Expected: all PASS.
- [ ] **Step 5:** Commit: `docs(poc-2): results write-up and roadmap outcome`.

## POC 2 exit check

- CI is green, including the new server tests and the Kotlin and Swift engine tests.
- `poc-2-results.csv`: 14 rows, every FAIL explained.
- `poc-2-torture.csv`: 500 rows, 0 bricks, and ≥ 20 runs of every fault type per platform.
- The write-up gives a verdict per goal, and the roadmap records GO or NO-GO.
