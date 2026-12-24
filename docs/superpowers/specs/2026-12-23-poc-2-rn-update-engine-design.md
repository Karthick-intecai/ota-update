# POC 2: our own React Native update engine (Kotlin + Swift)

Date: 2026-12-23 · Phase 1, proof of concept 2 of 4 · Roadmap: `docs/ROADMAP.md` (Phase 1 table, row 2) · Predecessor: POC 1 (`docs/research/poc/poc-1-expo-update-server.md`)

## Intent and the why

The MVP plan has two update paths: Expo apps, which POC 1 proved our server can serve with Expo's own client, and plain ("bare") React Native apps, where **we** write the client. That client is the riskiest thing in the whole product. A bug there leaves customers' apps unable to start on their users' phones, and no amount of dashboard polish recovers that trust.

This POC answers one question with evidence: **can we safely own the update engine for bare React Native apps?** The answer feeds a gate in the roadmap. If the engine can't reach zero bricked apps under fault injection, the MVP ships **Expo-only** and the bare-RN engine moves to V1.

A "brick" in this document means: after a fault, the app can no longer reach a working, rendered JavaScript screen within 3 cold launches, without reinstalling. The launch during which the fault was injected doesn't count toward the 3.

## Goals (pass criteria)

On the Android emulator and the iOS simulator, with release builds of the demo app `examples/rn-app` (React Native 0.89.1, Hermes, New Architecture):

1. **Installs an update:** the app checks at launch, downloads a newer bundle in the background, and runs it on the next cold start.
2. **Updates assets too:** an update that changes an image shows the new image.
3. **Rejects bad updates:** a manifest with a bad Ed25519 signature is never applied, and neither is a file whose SHA-256 doesn't match the manifest. The app stays on what it was running.
4. **Rolls back automatically:** an update that crashes on launch is undone without user action. The app ends up on the last good update, or on the built-in bundle if there is none.
5. **Obeys a server rollback:** a signed "roll back to built-in" directive returns the app to its built-in bundle.
6. **Survives the server being down:** the app starts normally on whatever it last ran.
7. **Survives being killed mid-download:** the update is applied later (resumed or restarted), and the app always starts meanwhile.
8. **Torture test: zero bricks in 250 fault-injection runs per platform** (500 total). See the fault model below.

## Measurements (recorded, not gating)

- APK size added by the Ed25519 library needed on Android below 13 (API 33). This is also POC 3's crypto question.
- Cold-start time added by the engine, comparing the built-in bundle with and without the engine.
- Update check time, and download time for one bundle on the local network.
- How many runs and launches each rollback took in the torture test.

## Non-goals

- **Patches (bsdiff):** POC 3 measures Hermes patch sizes. Here every update is a full bundle plus assets.
- **Staged rollouts, channels, telemetry, a dashboard, a CLI:** all later. POC 4 spikes the backend and CLI.
- **Key rotation and multi-key chains:** one pinned public key per app.
- **Real phones, cellular networks, HTTPS, CDN:** later, on the VM.
- **Expo apps:** POC 1 covered them. This engine is for bare React Native only.
- **Production polish:** no Maven/npm/CocoaPods publishing, no public API stability.

## Anti-goals (a failure even if everything else "works")

- **The built-in bundle is never modified or deleted.** It is the last line of defence.
- **Nothing unverified is ever run.** A bundle is launched only if its manifest signature verified and every file's SHA-256 matched, both at install time and in a cheap check of the bundle file at launch.
- **No forking React Native, and no patching `node_modules`.** The engine plugs into the hooks React Native already offers.
- **Fault-injection hooks never ship enabled.** They're compiled in only for the POC's test builds, behind an explicit build flag, and absent from a normal release build.
- **No verification switched off "for testing".** Tamper tests use a server switch, as in POC 1, never a client switch.

## Constraints and facts the design rests on

- **The Android hook:** `getDefaultReactHost(..., jsBundleFilePath = ...)` in `MainApplication.kt`. A non-null file path makes React Native load the bundle from disk (`DefaultReactHost.kt` L79–86). `null` means the built-in asset `index.android.bundle`.
- **The iOS hook:** `override func bundleURL()` in `SceneDelegate.swift` (L49–53). The release path currently returns `Bundle.main.url(forResource: "main", withExtension: "jsbundle")`.
- **Minimum OS:** Android `minSdk` 24 (app and `sdk/android/ota-sdk`). iOS deployment target 15.1 (app) and `.iOS(.v15)` (`sdk/ios/Package.swift`).
- **Ed25519 availability:**
  - iOS: CryptoKit `Curve25519.Signing` covers every supported iOS version.
  - Android: the platform `Signature("Ed25519")` exists from API 33. API 24–32 needs a bundled, audited library. **Decision: BouncyCastle (`bcprov`) for API < 33, platform crypto on 33+.** Never hand-written crypto.
- **Release bundles are Hermes bytecode.** The publish step must compile with the Hermes compiler matching the app's React Native version: `hermesc`, available in the app's pods at `ios/Pods/hermes-engine/destroot/bin/hermesc` and as the `hermes-compiler` npm package.
- **Asset paths:** React Native resolves a file-loaded bundle's assets relative to the bundle's folder: `drawable-*` folders on Android, `assets/` on iOS. The installed update's folder must have the layout `react-native bundle --assets-dest` produces for that platform.
- **Where the code lives:** the Phase 0 SDK skeletons exist for this: `sdk/android/ota-sdk` (Kotlin), `sdk/ios` (Swift package), `sdk/react-native` (JS package). The engine is written there, labelled prototype, so Phase 2 hardens it rather than rewriting it.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. Our own engine in the SDK skeletons, using React Native's bundle hooks** | Most work. Answers the actual question, and the code becomes the MVP engine | **Chosen** |
| B. Reuse an existing open-source engine (CodePush fork, hot-updater, Zepto Delta's SDK) | Faster demo, but it doesn't prove *we* can own it; licence and architecture lock-in; the research rules out basing the product on Delta | Rejected |
| C. Point stock `expo-updates` at bare RN (it supports bare apps) | Already proven in POC 1. But it ties bare-RN customers to Expo's client and RSA signing, and doesn't answer the gate question | Rejected for this POC; note as a fallback option in the write-up |

**Your call (approved 2026-12-23):** approach A, with the design below.

## Design

### Pieces

1. **`poc/rn-server`:** a small TypeScript (Fastify, Node 24 type stripping) server, structured like `poc/expo-server`.
   - `GET /api/manifest?platform=&runtimeVersion=&currentUpdateId=` returns JSON `{ manifest: <base64 of manifest JSON bytes>, signature: <base64 Ed25519 over those exact bytes>, keyId }`, `{ directive: <base64 bytes>, signature, keyId }` for a rollback, or `204` when there's nothing new.
   - `GET /api/assets?...` serves files. It supports `Range` requests, so downloads can resume.
   - Test switches in `state.json`, as in POC 1: `tamperSignature`, `tamperFileHash`, `rollBackToEmbedded`, `throttleBytesPerSec` (slows downloads so kills land mid-download), and `truncateDownloads`.
   - A publish script runs `react-native bundle` (release, per platform), compiles with `hermesc`, collects the assets, and writes the update folder with its manifest.
   - The signing private key is git-ignored; only the public key is committed.
2. **Manifest** (the same JSON shape on both platforms):
   ```json
   { "id": "<uuid>", "createdAt": "<ISO-8601>", "runtimeVersion": "poc-2", "platform": "android|ios",
     "launchAsset": { "path": "index.android.bundle", "sha256": "<hex>", "size": 123 },
     "assets": [ { "path": "drawable-mdpi/assets_logo.png", "sha256": "<hex>", "size": 456 } ] }
   ```
   Directive: `{ "type": "rollBackToEmbedded", "createdAt": "<ISO-8601>" }`. The client rejects a manifest whose `runtimeVersion` or `platform` doesn't match its own, and one whose `createdAt` is older than the update it already runs. This is basic downgrade protection.
3. **The engine core** (Kotlin in `sdk/android/ota-sdk`, Swift in `sdk/ios`). Same behaviour, same state machine, same test vectors, separate code:
   - **Storage:** `<app files>/ota/` holds `updates/<id>/` (the installed bundle plus assets), `downloads/<id>/` (in progress), and `state.json`.
   - **State is written atomically:** write a temp file, fsync, rename. `state.json` holds:
     - `current` (the id to launch, or null for built-in)
     - `lastGood`
     - `pendingLaunch`: the id being tried this launch, and its unhealthy-launch count
     - `badIds`: updates that failed, never retried
   - **Launch decision** (synchronous, before React Native starts, cheap):
     - Read the state.
     - If the update being tried has 2 or more failed launches, mark it bad and fall back to `lastGood`, then to built-in.
     - Check that the chosen bundle file exists and its size matches the manifest. If not, fall back.
     - Return the bundle path to the hook (`jsBundleFilePath` / `bundleURL`).
     - Any exception inside the launch decision means built-in. **The launch decision must never throw out to the app.**
   - **Check and download** (background, after launch):
     - Fetch the manifest and verify the Ed25519 signature over the exact bytes.
     - Validate the runtime, platform and `createdAt`.
     - Skip `badIds` and the update already running.
     - Download each file into `downloads/<id>/`, resuming with `Range` if a partial file exists.
     - Check each file's SHA-256 against the manifest.
     - Move the folder to `updates/<id>/` with a single rename, then set `current = id` in the state. Activation happens on the next cold start.
     - Old update folders other than `current` and `lastGood` are deleted.
   - **Health:**
     - **Successful launch:** the first launch of an update is successful when JS calls `markHealthy()`, or automatically after 10 seconds since the bundle started with no fatal error. Then `lastGood = current`.
     - **Failed launch, primary detection:** a JS fatal-error handler and a native uncaught-exception handler record "this launch failed" synchronously before the process dies.
     - **Failed launch, backstop:** a launch counter catches native crashes before the handlers are installed, and hangs. It counts launches of an update that ended before reaching healthy.
     - **Thresholds (fixed, so the brick window always holds):**
       - **1 handler-recorded failure:** roll back on the very next launch.
       - **2 unexplained unhealthy launches:** roll back on the third launch.
       - Worst case: the fault launch, then two unexplained deaths, then the third launch runs the fallback. That's within the 3-launch window. The builder must not raise these numbers.
     - **False rollbacks** (a good update rolled back because the user closed the app twice within 10 s) don't fail goal 8. The torture harness counts them in their own column, and the write-up reports the rate as a product risk with options (for example, Android's `ApplicationExitInfo` on API 30+ can tell a user's swipe-away from a crash).
   - **Server rollback directive:** verified like a manifest. Sets `current = null` (built-in), clears `lastGood`, and stores the directive's `createdAt` as `rolledBackAt`. From then on the client ignores any update whose `createdAt` is not newer than `rolledBackAt`. This is the same rule Expo's client uses with `commitTime`.
   - **What goes into `badIds`:** only updates that *crashed* (failed launches). A download that fails its signature or hash check is treated as transient: the partial or corrupt files are deleted (a file that fails its hash is never resumed), the id is **not** marked bad, and the next check starts that update from scratch.
   - **Built-in bundle identity:** the state records which app build it belongs to (Android `versionCode` + `versionName`, iOS `CFBundleVersion` + `CFBundleShortVersionString`). If the installed app build differs from the one in the state, all downloaded updates and the state are discarded before the launch decision, so a newer store build always wins over updates downloaded for an older one. Production needs this too.
4. **React Native bridge** (`sdk/react-native`): a TurboModule (Codegen spec) exposing `markHealthy()`, `getCurrentUpdate(): { id | null, isEmbedded }`, and `checkForUpdate()` (manual trigger; automatic at launch anyway). The report's decision point, TurboModule or Nitro, is settled here as **TurboModule** for the POC, because it adds no dependency. Revisit for the MVP.
   - The package becomes an autolinkable React Native library: an `android/` folder depending on the engine module, and a podspec compiling the engine's Swift sources plus the bridge.
   - **Android build wiring (my call):** the demo app consumes `sdk/android` as a Gradle *included build* (`includeBuild("../../sdk/android")` with dependency substitution for `dev.ota:ota-sdk`). Both the React Native library's `android/` module and the app itself (for `MainApplication.kt`) depend on it. If the AGP versions of `sdk/android` and the React Native app can't coexist in one build, the fallback is for the library's `android/` module to compile the engine's Kotlin source set directly. Record whichever happens as a ruling. The existing `sdk/android` CI job keeps building and testing the engine standalone.
5. **Demo app wiring** (`examples/rn-app`):
   - `MainApplication.kt` passes `jsBundleFilePath = OtaEngine.launchBundlePath(context)`.
   - `SceneDelegate.bundleURL()` returns `OtaEngine.launchBundleURL() ?? Bundle.main.url(...)` in release.
   - Both get the server URL, the runtime version and the Ed25519 public key from build config (Gradle property / Info.plist), not hard-coded.
   - The screen shows `BUNDLE: <label>`, `UPDATE: <id|embedded>`, and one image, as in POC 1.
   - Debug builds keep using Metro unchanged.

### Fault model for the torture test (goal 8)

An automated host-side harness (shell plus `adb` / `simctl`, like POC 1's `run-cell.sh`, but committed this time so results are reproducible) runs 250 iterations per platform.

**Devices (my call):**
- **Android:** the 250 runs are split between two emulators, so both Ed25519 paths are torture-tested. That's 125 runs on API 37 (platform crypto) and 125 on a new API 30 emulator (BouncyCastle). Creating the API 30 emulator is part of the work.
- **iOS:** all 250 runs on the iPhone 17 Pro simulator (CryptoKit on every version).

**State between iterations (my call):** state carries over from one iteration to the next, so the engine meets realistic states: a last-good update present, bad ids remembered, old folders on disk. Each iteration the server publishes a *fresh* update with a new id and a newer `createdAt`, by re-signing pre-built "good" or "crashing" bundles. It doesn't rebuild with Metro every time. Every 25 iterations the app's data is wiped, to also cover fresh installs.

Each iteration picks one fault at random:

| Fault | How it's injected |
|---|---|
| Kill mid-download | Server throttled; app killed (`am force-stop`, `kill -9` / `simctl terminate`) after a random 0–N s |
| Kill at an exact engine step | Test-build-only fault points in the engine. A launch argument or file names a point (after download, after hash check, before rename, after rename before state write, after state write, during launch decision, before healthy) and the engine kills its own process there |
| Corrupt or truncated download | Server switch: truncate, or flip a byte |
| Bad signature / bad file hash | Server switches |
| Crashing update | Publish a bundle that throws at startup |
| Server down mid-check | Server process stopped at a random moment |
| Quick user-style kill | Kill shortly after a cold start, before the 10 s health mark (tests false rollbacks) |

**After each fault**, the harness cold-launches the app up to 3 times and requires a rendered screen. Detection: the bridge logs a `OTA_RENDERED id=<id|embedded>` line from the screen's first effect, read from logcat or the unified log. The harness also checks that the running bundle is one that was legitimately published and verified, never a corrupted one. Any iteration that fails that check is a brick. It's recorded with full logs and an engine-state dump, and the run is a **FAIL** for goal 8.

All results go to `docs/research/poc/poc-2-results.csv` and `poc-2-torture.csv`, with the logs needed to trace every claim committed. That's a lesson from the POC 1 review.

### Tests in code

- **Shared test vectors** (`sdk/test-vectors/`, JSON), used by both the Kotlin and Swift unit tests:
  - Ed25519 vectors from RFC 8032, plus our manifest signed with a test key
  - good and bad manifests
  - every state transition of the launch decision: fresh install, good update, failed launch counts, bad id skipped, missing file, corrupt state file, rollback directive
- **Unit tests run in CI:** JVM tests for Kotlin, `swift test` for Swift. They cover the launch decision (including "a corrupt or unreadable `state.json` means built-in, never a throw"), atomic state writes, verification, resumable downloads against a local test server, and old-folder cleanup.
- **Server tests (Vitest)** for the manifest, the signature, `Range` and the switches, as in POC 1.

## Left to the builder

- The exact Kotlin and Swift file split, class names, HTTP client (OkHttp vs `HttpURLConnection` on Android; `URLSession` on iOS), and coroutine and async style.
- How the 10-second health timer and the crash handlers hook into React Native's error handling on each platform, within the rules above.
- How the podspec includes the Swift engine sources: directly from `sdk/ios/Sources`, or a separate pod.
- Harness timings (throttle speed, kill windows), as long as each fault type gets at least 20 of the 250 iterations per platform.
- The format of the 3-launch check output, as long as it's committed and traceable.

## Output

- `docs/research/poc/poc-2-rn-update-engine.md`: a verdict per goal, the measurements, the torture-test summary (per fault type: runs, rollbacks, bricks), surprises, MVP implications, and open questions.
- **Roadmap outcome note:** the go/no-go on the MVP gate.

## Size

About 3–4 weeks of work. It's the biggest of the four POCs: two native engines, a bridge, a server, and a harness that runs for hours per platform.
