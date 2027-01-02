# Phase 3.1: crash SDK and ingest — device proof

Date: 2026-12-31. Design: `docs/superpowers/specs/2026-12-30-phase-3-1-crash-sdk-design.md`.
Plan: `docs/superpowers/plans/2026-12-30-phase-3-1-crash-sdk.md`. Script: `poc/obs-e2e/` (README there).

## Set-up

- **Mac:** Intel x86_64, Docker running the local stack (Postgres, ClickHouse, OpenBao, SeaweedFS,
  Valkey, Mailpit) and the server on `:4000`.
- **Android:** emulator `Api30` (Android 11, google_apis, x86_64, 3 GB). The API 37 Play Store image
  slowed launches to over a minute on this Mac while Docker ran, and the emulator crashed twice while a
  release build ran beside it, so builds run with the emulator off (`OTA_E2E_BUILD_ONLY=1`) and the
  cases on that build afterwards (`OTA_E2E_REUSE=1`).
- **iOS:** simulator iPhone 16.
- **Apps:** `examples/rn-app` (bare React Native with the OTA engine) and `examples/expo-app` (Expo
  with `expo-updates`), release builds with the crash-test hooks on.

## Results

Each case launches the app with a test action, checks the report reaches the server (through the
dashboard's events API) with the right type, mechanism, store version and update id. Evidence per run:
`docs/research/poc/phase-3-1-crash-sdk/<platform>-<app>/` (results.csv, the stored events, device log).

| Case | Android bare RN | Android Expo | iOS bare RN | iOS Expo |
|---|---|---|---|---|
| JS error (`crash-js`) | ✓ `error/js` | ✓ `error/js` | ✓ `error/js` | ✓ `error/js` |
| Unhandled promise (`reject-js`) | ✓ `error/js_promise` | ✓ `error/js_promise` | ✓ `error/js_promise` | ✓ `error/js_promise` |
| Native crash (`crash-native`) | ✓ `crash/jvm` | ✓ `crash/jvm` | ✓ `crash/signal` | ✓ `crash/signal` |
| Freeze (`freeze`) | ✓ `anr/anr` (next launch) | ✓ `anr/anr` (next launch) | ✓ `hang/hang` (in place) | ✓ `hang/hang` (in place) |
| JS error after an OTA update | ✓ carries the release id | n/a (Expo apps don't use our engine) | ✓ carries the release id | n/a |
| Start-up, median `cpuMs` (≤ 5) | ✓ 1.81 (13 launches) | ✓ 3.87 (10 cold starts) | ✓ 0.20 (10 cold starts) | ✓ 0.34 (10 cold starts) |

Every case passes on all four. No case stored a duplicate (the native copy of a JS fatal is dropped). Reports carry `updateId:
embedded` until an OTA update runs; the bare React Native run then carries the release id.

The Android bare React Native run used the first test freeze of 20 s; the other three ran with 45 s.

The Android bare React Native start-up figure is the median over all the run's launches (the first
version of the script). Later runs take 10 plain cold starts at the end instead: the Expo run's
launches during the crash cases read up to 47 ms, while quiet cold starts of the same build read
1.7–4 ms. The emulator's guest counts time the host spends elsewhere as the thread's CPU time.

## What the device runs found (fixed, with tests)

| Found | Fix |
|---|---|
| React Native autolinking guessed the Android package class from the namespace; the release build failed | `react-native.config.js` names `dev.ota.observability.reactnative.ObservabilityPackage` |
| One fatal JS error was stored twice: as `error/js` and as React Native's native copy (`JavascriptException` on Android, `RCTFatalException` on iOS) | the native copy is dropped: Android within 10 s of a captured JS fatal; iOS when the KSCrash report carries `otaJsFatal` |
| Start-up took 29–1501 ms on the main thread (Android) | before the first screen only the crash handler is installed; the rest starts when the main thread is first idle (iOS: on the background queue at once). JS builds the reporter on demand |
| An ANR reported on the next launch had no update id: the launch record was written before the OTA engine named the launch | the record (and on iOS the KSCrash identity) is refreshed every 2 s for the first minute; the next launch falls back to the engine's file when it still names the dead process |
| Importing the package in Node (Expo Router evaluates route files there) threw: no `TurboModuleRegistry` | the native module lookup is guarded; off-device everything is a no-op |
| The Expo plugin passed only the ingest key to the manifest and Info.plist steps; app id, server and test-hook flag were dropped, so an Expo app recorded nothing | the plugin passes every option; a test runs the real plugin entry |
| iOS: a native crash a few seconds after launch had no update id. KSCrash writes the identity saved before the crash, and it was refreshed by a 2 s timer on the queue that also does the first (network) send | the identity is saved right after the launch record, then checked every 0.25 s for 10 s on a queue of its own |
| iOS: about 5 ms on the main thread per launch (reading the config, first use of the Swift code) | the main thread only sets two hooks; everything else, the config included, runs on the background queue (0.2 ms) |

The test script also needed fixes on this emulator, none in the SDK:
- **Waiting for JavaScript:** the Expo app starts its JavaScript 8–90 s after launch, so the script
  waits for React Native's start line before acting on the app.
- **The ANR dialog:**
  - a stale screen dump made it tap a dialog that wasn't there yet;
  - a 20 s test freeze sometimes ended before Android had shown and handled the "not responding"
    dialog (the test freeze is now 45 s).
- **Plain HTTP:** the Expo test build allows it after prebuild, for the local `http://localhost:4000`.
- **Builds:** they run with the emulator off (see Set-up).

## Start-up cost

`OTA_OBS_START` logs `mainMs` (wall-clock on the main thread) and `cpuMs` (the main thread's own CPU
time). The gate is the median `cpuMs` over the run's launches, ≤ 5 ms. On the emulator, wall-clock time
also holds waits on the system during process start: before the change, the main thread spent about
6 ms of real work plus about 40 ms waiting on `system_server` (reading the config, starting a thread).

## Delivery

An event can reach the server twice: the app sends it and dies before deleting it from its queue, and
the next launch sends it again. The `events` table is a `ReplacingMergeTree` keyed by event id and the
API reads it with `FINAL`, so each event counts once.

## Live test on the free VM (2026-12-31)

Deployed `phase-3-1-crash-sdk` to the VM with `infra/vm/deploy.sh`. The smoke test passed, including
the new check that the ingest route refuses an unknown key (401). ClickHouse runs there at about
120 MB and 4% CPU with the 2 GB cap. `db-init` created its tables, and the key safe stayed unsealed.

Then the two `test-ota` apps (Expo SDK 58 and bare React Native 0.89), as Android release builds on the emulator,
reporting to `https://api.thedev.dpdns.org`:

| App | First crash (store build) | Crash after an OTA update |
|---|---|---|
| Expo (`test-expo`) | ✓ `error/js` fatal, `updateId: embedded` | ✓ fatal, `updateId` = the release (`16001fff…`) |
| Bare React Native (`test-rn`) | ✓ `error/js` fatal, `updateId: embedded` | ✓ fatal, `updateId` = the release (`33dc141e…`) |

The first crash in each app is a `throw` directly in a button's `onPress`; the second, shipped as
an OTA update with `ota release --deploy production`, throws from a timer. Both reach the server.

What the live test showed:

- **Install the package from npm, not as a local folder with bun.** `bun add file:<folder>` installs
  every file as a symlink. Expo's autolinking then can't find the Android package class, so the
  native side is silently left out of the build, and Metro can't resolve symlinked packages either. Installed from the
  packed tarball (`npm pack`, what a customer gets from npm), both apps link correctly. Real installs are
  unaffected, but `ota doctor` could check that the native module is linked.
- **Reports survive a network outage.** The emulator lost DNS for about 17 minutes. The Expo app's
  crash was kept on the phone and sent at the next launch with working network.
- **An Expo release build stays open after a JS fatal** (Expo's own handling); the report is still
  stored as fatal.
- The Cloudflare tunnel dropped all four connections once for a few seconds (`no recent network
  activity`) and reconnected by itself; phones retry, so nothing was lost.

### Re-test after the review fixes (2027-01-02)

Same two apps and emulator, rebuilt with the fixed package (installed from a fresh `npm pack`),
against the VM after redeploying the branch. Sessions read straight from ClickHouse:

| App | Open 45 s, background 40 s | Crash (JS fatal) | Reopen after the crash |
|---|---|---|---|
| Bare React Native (update `33dc141e`) | `ok`, 44 s | `crashed`, report stored with the update id | new `ok` session |
| Expo (embedded bundle) | `ok`, 29 s | `crashed`, report stored | new `ok` session |

- Before the fix, every launch produced a 0-length `abnormal` session and no crash ever showed as
  `crashed`. Now `abnormal` appears only where it should: a session left open by a process that was
  killed without a crash report (an old pre-fix session, and one `am force-stop` in this run).
- The Expo app launched its new embedded bundle, not the older OTA update it had: expo-updates
  prefers an embedded bundle newer than the stored update, as expected after a new store build.
- Crash package start-up on normal cold starts: 2.2–2.4 ms (Expo), 1.8–2.4 ms (bare React Native),
  one 7.4 ms run while the Mac was loaded. The first launch after installing took 254 ms of main
  thread, while Android was still preparing the app's code; later launches are back to ~2 ms.
- The emulator's first boot had a crashing Android system process (no settings service, no DNS);
  a cold boot fixed it. Not related to the apps.

### iOS live test (2027-01-02)

**Expo (SDK 58, iOS 26 simulator, release build, reporting to the VM).** A simulator button can't be
tapped from the command line, so the test app throws the same test error 3 s after a launch with
`-otaCrashTest 1` (read through React Native's `Settings`, iOS only).

| Step | Result |
|---|---|
| Open 45 s, switch to Settings 40 s, come back | session `ok`, 49 s |
| Launch with the crash flag | session `crashed`; the JS report arrives (`platform: ios`, `mechanism: js`) |
| Reopen | new `ok` session |
| Crash package start-up | 0.88 ms main thread |

- **Found and fixed: every Expo JS fatal was stored twice on iOS.** expo-updates takes a fatal JS error
  over in release builds and re-raises it from `EXUpdates.ErrorRecovery.crash`. KSCrash recorded that
  as a second, native crash (`EXC_BAD_ACCESS`, "SIGBUS at 0x0"). It is now dropped like React Native's
  `RCTFatalException` when the JS handler already reported the error; after the fix, one report per crash.
- The session opened right after a crash starts without an update id (the identity arrives from JS a
  moment later). Minor; left for release health (Phase 3.4).

**Bare React Native (0.89.1, iOS 26 simulator, release build, reporting to the VM).**

| Step | Result |
|---|---|
| Open 45 s, switch to Settings 40 s, come back | session `ok`, 49 s |
| Launch with the crash flag | session `crashed`; the JS report arrives |
| Reopen | new `ok` session |
| Crash package start-up | 1.78 ms main thread |

- **Found and fixed: every JS fatal was also stored as a native crash here too.** React Native re-throws the
  error from `ObjCTurboModule`, a different route from expo-updates, so the first fix missed it. The filter
  now drops any crash whose crashing thread throws an Objective-C exception after the JS handler reported a
  fatal; this covers both routes. Other native crashes are kept (unit test). Re-tested live: one report.
- Reports wait for the next launch; they reached the VM about 2 minutes after the crash.

**How the bare React Native app was built, and the packaging problems found on the way.** This app was
created in React Native's new Swift Package Manager mode, and neither `@ota/react-native` nor
`@ota/observability` can be linked there: each mixes Swift and Objective-C in one target, which SPM refuses.
Switching the app to CocoaPods exposed a worse problem: the engine's pod depends on `OTASDK` by name and the
npm package doesn't ship our copy, so CocoaPods installed an **unrelated public pod called `OTASDK`** (a BLE
SDK from another GitHub account). No code from it ran (no install scripts; the install failed before
anything was built) and it was deleted. The test then used CocoaPods with `OTASDK` pointed at our copy in
the repo, as the example apps do. Both problems come from how the Phase 2 engine is packaged and must be
fixed before the SDKs are published.

### Engine packaging re-test (2027-01-02)

After the engine packaging build, the bare React Native test app (`otatestrn`, React Native 0.89.1) was
switched back to **Swift Package Manager mode with no workaround** (no Podfile line, no repo path) and
installed `@ota/react-native` and `@ota/observability` from their packed tarballs. Its iOS launch code
gained the README's two engine lines (`import OtaReactNative`, `OTAEngine.launchBundleURL()`). One OTA
release per platform was published to production (`ota release --deploy production`).

| | iOS (SPM, simulator) | Android (emulator) |
|---|---|---|
| Built-in bundle: session, crash, reopen | `ok` 52 s / `crashed` / `ok`; one report, `updateId: embedded` | (covered by the 3.1 tests) |
| Engine downloads the update | `OTA_CHECK result=installed(a72ccba6…)` | `OTA_CHECK result=Installed(feb5bcd4…)` |
| Next launch runs it | `OTA_LAUNCH id=a72ccba6…`, `OTA_HEALTHY` | `OTA_LAUNCH id=feb5bcd4…`, `OTA_HEALTHY` |
| Crash after the update | "on iOS after an update", `updateId: a72ccba6…` | "after an update", `updateId: feb5bcd4…` |
| Sessions after the update | `crashed` then `ok`, both tagged `a72ccba6…` | `crashed` then `ok`, both tagged `feb5bcd4…` |
| Crash package start-up | 1.8–3.3 ms | — |

- **Found and fixed: every bare React Native iOS update with a scoped-package or `@2x`/`@3x` image was
  refused.** Both engines allowed only `A–Z a–z 0–9 . _ -` in asset path parts; React Native's iOS asset
  paths hold `@` (`assets/node_modules/@react-native/...`). The first iOS try logged
  `OTA_CHECK result=rejected("bad manifest: … unsafe path assets/node_modules/@react-native/…")`. Path
  parts now follow the server's rule (no empty, `.` or `..` part, no backslash) plus no control
  characters; update ids keep the strict rule. This dated from Phase 2; Android's flattened asset names
  never hit it.
