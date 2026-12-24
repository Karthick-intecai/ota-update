# POC 2 results: can our own engine update a bare React Native app safely?

Run: 2026-12-23 · Branch `poc-2-rn-update-engine` · Design: `docs/superpowers/specs/2026-12-23-poc-2-rn-update-engine-design.md` · Goal experiments: [`poc-2-results.csv`](poc-2-results.csv), [`poc-2-evidence/`](poc-2-evidence/) · Torture test: [`poc-2-torture.csv`](poc-2-torture.csv), [`poc-2-torture-logs/`](poc-2-torture-logs/) · Measurements: [`poc-2-measurements.csv`](poc-2-measurements.csv) · Bugs found on the way: [`poc-2-findings/`](poc-2-findings/) · How to repeat: [`poc-2-runbook.md`](poc-2-runbook.md), [`poc/rn-harness/`](../../../poc/rn-harness/)

## 1. Verdict

**Yes: GO for bare React Native in the MVP.** Our own update engine (Kotlin in `sdk/android/ota-sdk`, Swift in `sdk/ios`, a TurboModule bridge in `sdk/react-native`) updated a stock React Native 0.89.1 app (Hermes, New Architecture, release builds) on Android and iOS. All 16 goal experiments passed, and the fault-injection torture test ran **500 times with 0 bricks**. React Native was not forked and `node_modules` was not edited; the only hooks are `getDefaultReactHost(jsBundleFilePath=)` and `SceneDelegate.bundleURL()`.

The torture test earned its keep: it found **two real engine bugs** (findings 1 and 3, §5). The first could brick an app; the second crashed a launch and wrongly marked a good update as bad. Both were fixed test-first, and every batch was re-run from scratch after each fix. The final code review found three more engine issues, also fixed test-first (§5).

| Goal (from the spec) | Result | Evidence |
|---|---|---|
| 1. Installs an update | **PASS** 2/2 | G1 rows |
| 2. Updates assets too | **PASS** 2/2 | G2 rows (new image on screen) |
| 3. Rejects bad updates (bad Ed25519 signature; wrong SHA-256) | **PASS** 4/4 | G3a (signature), G3b (hash) rows |
| 4. Rolls back a crashing update automatically | **PASS** 2/2 | G4 rows |
| 5. Obeys a signed server rollback | **PASS** 2/2 | G5 rows |
| 6. Survives the server being down | **PASS** 2/2 | G6 rows (logged failed check, app renders) |
| 7. Survives being killed mid-download | **PASS** 2/2 | G7 rows |
| 8. Torture test: 0 bricks in 250 runs per platform | **PASS** 500 runs, 0 bricks | §3 |

## 2. Goal experiment matrix

Release builds on the Android emulator (Android 17, API 37, x86_64) and the iPhone 17 Pro simulator (iOS 26.5, Xcode 26.5). Goal 3 is split into two rows, signature and hash, so the CSV has 8 rows per platform (16) rather than the plan's 14.

| Platform | G1 install | G2 assets | G3a bad signature | G3b bad hash | G4 crash rollback | G5 server rollback | G6 server down | G7 killed mid-download |
|---|---|---|---|---|---|---|---|---|
| Android | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| iOS | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

Each cell links to `poc-2-evidence/<platform>-G*.log` (engine log lines) and a screenshot. The pass rule for each goal is in the runbook.

## 3. Torture test

**500 runs, 0 bricks.** Each run publishes a new update (good or crashing), injects one fault, then cold-launches the app up to 3 times. A **brick** is no rendered screen within those 3 launches, or a rendered bundle that was never published. The faults:

- `crash`: the new update throws on launch
- `kill_download`: the app is killed 1–4 s into a throttled download
- `corrupt`: the download is truncated, or one byte is flipped so the SHA-256 fails
- `bad_sig_hash`: the manifest signature or a file hash is tampered on the server
- `exact_step`: the engine kills itself at one of its named fault points (mid-download, after verify, mid-install, after the state write, during the launch decision, before healthy)
- `quick_kill`: the update installs, then the app is killed 2–6 s after the next cold start, before the 10 s health mark
- `server_down`: the server stops 0–2 s into the launch

App data is wiped every 25 runs; otherwise state carries over from run to run, as on a real phone.

| Fault | Android runs | Android rollbacks | iOS runs | iOS rollbacks | False rollbacks | Bricks |
|---|---|---|---|---|---|---|
| crash | 36 | 35 | 35 | 35 | 0 | 0 |
| kill_download | 35 | 0 | 36 | 0 | 0 | 0 |
| corrupt | 36 | 0 | 36 | 0 | 0 | 0 |
| bad_sig_hash | 35 | 0 | 36 | 0 | 0 | 0 |
| exact_step | 36 | 0 | 36 | 0 | 0 | 0 |
| quick_kill | 36 | 1 | 35 | 0 | 1 (Android 17) | 0 |
| server_down | 36 | 0 | 36 | 0 | 0 | 0 |
| **Total** | **250** | | **250** | | **1** | **0** |

Android is 125 runs on Android 17 (API 37, platform Ed25519) plus 125 on Android 11 (API 30, BouncyCastle Ed25519). iOS is 250 runs on iOS 26.5.

**How long rollbacks took:** a crashing update crashes once, on the first launch that runs it. In 69 of 70 rollbacks the app was back on a good bundle on the very next launch, because the crash handler recorded the failure and the engine rolled back straight away. In one Android run it took one launch more, so that user would have seen two crashes.

**The one crash run that didn't roll back** (Android 17, run 1) rendered the built-in bundle on its first launch. Its log wasn't kept (logs are kept for bricks, false rollbacks, multi-launch runs and every 25th run), so we can't say whether the crashing update had installed. It isn't a brick, and it isn't counted as rollback evidence.

**The one false rollback** (Android 17, run 3, [log](poc-2-torture-logs/android-api37-emulator-555-run3.log)) is the trade-off the design accepted: a good update was started twice and killed within seconds both times, before its 10 s health mark, so the engine treated it as broken and went back to the built-in bundle. See §6.

## 4. Measurements

Recorded, not gating. Raw rows in [`poc-2-measurements.csv`](poc-2-measurements.csv).

| What | Android | iOS |
|---|---|---|
| Engine code size | 31 KB of dex (`dev.ota.sdk`) | 151 KB engine + 10 KB bridge (text + data of the static libraries, x86_64 simulator build; an upper bound on what gets linked) |
| Ed25519 library for old OS versions | **3.48 MB of dex** for BouncyCastle 1.80 (needed below Android 13); 37% of the app's dex, because the demo app's release build doesn't run R8 | none: CryptoKit is built in |
| Cold start, built-in bundle, without → with engine (median of 10) | 491 → 522 ms (+31 ms, Android 11 emulator, `am start -W`) | 2.27 → 2.44 s (+170 ms, simulator; launch to first-screen log line, so it includes `simctl` and logging overhead; runs spread 1.6–2.6 s) |
| Update check, nothing new | 0.94 s from launch to result | 0.09 s |
| Check plus full download (4 files, 1.16 MB) | 0.88–2.72 s (3 runs) | 0.24–1.38 s (3 runs, 3 files, 1.16 MB) |

Downloads were over the emulator's or simulator's loopback to the Mac, so they measure the engine, not a real network. The first download in each set was the slowest (a cold connection and cold caches). The iOS cold-start gap (+170 ms) is larger than Android's and is worth a proper look in the MVP with Instruments; this harness measures to a log line, not to the first frame.

## 5. What the torture test found

Five problems turned up. Two were real engine bugs (one could brick an app); both are fixed, each with a test that failed first. The other three were harness or environment problems, fixed or discarded so they couldn't fake a result either way.

1. **Engine bug, fixed: the health clock started too early.** The engine marked an update healthy 10 s after the *process* started. On a slow device the JavaScript started 11 s after launch, so a crashing update was marked healthy before it ran, became "last good", and crashed every launch after that: a brick. The clock now starts when the JS bundle starts (`bundleStarted()`, called by the bridge's `installCrashHandler`). Evidence: [`finding-1-health-clock-android.log`](poc-2-findings/finding-1-health-clock-android.log).
2. **Harness: per-launch wait too short.** While the Mac was busy, the emulator sometimes took over 20 s just to start the app, so a working update was recorded as a brick. The harness now waits 45 s per launch. Evidence: [`finding-2-harness-timeout-android.log`](poc-2-findings/finding-2-harness-timeout-android.log).
3. **Engine bug, fixed: cleanup deleted the running update.** If an update check ran while the app was still trying out a new update, it could install an even newer one, and the cleanup step then deleted the folder of the update that was running. React Native crashed opening its bundle, and a good update was wrongly marked as broken; the app recovered on the next launch, so it wasn't a brick. Cleanup now always keeps the running update. Evidence: [`finding-3-cleanup-deleted-running-update-android.log`](poc-2-findings/finding-3-cleanup-deleted-running-update-android.log).
4. **Environment: the Mac's network address changed mid-run** and the lid closed, so 28 Android 11 runs never reached the server. They were discarded, and the test apps now use fixed host addresses (`10.0.2.2` on the emulator, `127.0.0.1` on the simulator).
5. **Harness: stale logs on Android 11.** On Android 11, `adb logcat -c` doesn't reliably clear the log, so the harness sometimes read the *previous* launch's "rendered" line. That produced 4 fake false rollbacks, and it could equally have hidden a brick. The harness now reads only lines written after each launch starts (`logcat -T`), as it already did on iOS. The whole Android 11 batch was discarded and re-run; the discarded rows are kept in [`finding-5-invalid-android11-batch.csv`](poc-2-findings/finding-5-invalid-android11-batch.csv). Every saved Android 17 and iOS log was checked for the same problem; none had it.

**Fixed after the final code review** (each with a test that failed first, on both engines unless noted; the torture batches ran before these fixes, which narrow behaviour rather than add any):

- **Kotlin accepted an update id of `.` or `..`** (Swift already rejected them). A signed but malicious manifest could have made the installer delete every installed update. The rules now live in shared test cases, `sdk/test-vectors/unsafe-manifests.json`, so the two engines can't drift apart.
- **An update proven healthy during a newer update's install was never recorded as "last good".** If the newer one then crashed, the app rolled back further than it needed to. `markHealthy` now promotes the update on trial even when a newer one is already installed (`HealthTransition`).
- **Two update checks could run at once** (the launch check and the bridge's `checkForUpdate()`), sharing download folders. Checks now run one at a time per process.

## 6. What surprised us

- **Slow devices are where the bugs live.** Findings 1 and 3 only showed up because the Intel Mac's emulator is slow: JS starting 11 s after launch, update checks overlapping a trial launch. Real low-end phones are slow in the same ways. The MVP's test plan needs a deliberately slow device.
- **"Healthy" has to be measured from the JS bundle start,** not from process start. Anything timed from process start is wrong on slow devices.
- **iOS doesn't resume a download cut off in its first chunk.** URLSession buffers the first data, so a very early kill leaves no partial file and the download restarts from zero. Still correct, just not resumed.
- **BouncyCastle is big without R8.** 3.48 MB of dex just to verify Ed25519 below Android 13. With R8 most of it should strip away, since only the Ed25519 signer is used. POC 3 should measure the shrunk size against native P-256.
- **The Gradle included build didn't work:** the engine's AGP 9.5.3 needs Gradle 9.6, and the React Native 0.89 app runs Gradle 9.4.1. The bridge compiles the engine's Kotlin sources directly instead (the design's fallback).

## 7. What this means for the Phase 2 MVP

- **GO:** bare React Native is in the MVP alongside Expo, using this engine, hardened.
- **False rollbacks are a product risk to design for.** Two quick closes of a good update in a row (each within 10 s of starting) roll it back. In this test that happened in 1 of 71 `quick_kill` runs, but that fault is far harsher than real use. Options for the MVP:
  - report every automatic rollback to the server with its reason ("2 unhealthy starts" vs "crash recorded"), so a bad rollout and a jumpy user look different on the dashboard
  - count a launch as unhealthy only if it was killed by a crash, not by the user (on Android, `ApplicationExitInfo` gives the exit reason from API 30)
  - let the app call `markHealthy()` as soon as its first screen is usable; the 10 s timer is only the fallback
- **Decide the launch bundle when React Native starts, not when the app process starts.** On Android the demo app decides in `Application.onCreate`, which also runs for background work (push notifications, jobs, receivers). In a real app, each background wake-up would count as an unhealthy launch and could roll back a good update. The demo app has no background components, so the results stand, but the MVP integration must decide when the `ReactHost` is created.
- **Keep the torture harness.** It belongs in CI for the engine, on a slow emulator, with the 0-brick gate.
- **Signing:** keep Ed25519, but decide in POC 3 whether to ship BouncyCastle (with R8) or use P-256 below Android 13.

## 8. Open questions

- What is the false-rollback rate in real use? Only telemetry from real apps can say.
- How does the engine behave on real low-end phones? Everything here ran on an emulator or simulator; real devices come with the VM.
- How much of BouncyCastle survives R8? (POC 3.)
- Should the engine resume a download cut off in its first chunk on iOS, or is restarting fine?
