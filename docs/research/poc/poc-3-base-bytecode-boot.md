# POC 3 follow-up: does a `-base-bytecode` bundle boot? (2026-12-26)

POC 3 picked bsdiff over bundles compiled with Hermes's `-base-bytecode` option (13.8% median patch
size, against 38.7% for plain bsdiff), but it only measured sizes. The release-pipeline design asked
that someone first check that a bundle compiled this way actually starts in a real app.

**Result: PASS.** The bare React Native demo app started from a `-base-bytecode` bundle and showed
that bundle's text. Logcat had no Hermes error and no crash.

## Setup

- App: `examples/rn-app`, React Native 0.89.1, release build, signed with the debug key.
- Compiler: the app's own `hermesc` (Hermes release 260318099.0.9, HBC bytecode version 99).
- Device: Android emulator `Medium_Phone`, API 37.

## Steps

1. Bundled the app's JavaScript twice with `react-native bundle --platform android --dev false`.
   The only difference was the label in `src/otaLabel.ts`: `BOOT-A`, then `BOOT-B` (restored
   afterwards).
2. Compiled them:
   ```sh
   hermesc -emit-binary -O -out A.hbc A.js
   hermesc -emit-binary -O -base-bytecode A.hbc -out B.hbc B.js
   ```
3. Built the release APK with `./gradlew assembleRelease`, then made two copies with
   `assets/index.android.bundle` replaced by `A.hbc` and by `B.hbc`, each zipaligned and re-signed.
4. Installed each copy fresh and cold-started it (`am start -W`), with no update server running, so
   the app loaded its built-in bundle.

## Evidence

- B started (`Status: ok`) and logged `Running "OtaRnExample"` and `OTA_RENDERED id=embedded`; no
  `FATAL EXCEPTION`, no Hermes error. Excerpt: [`logcat-B-excerpt.txt`](poc-3-base-bytecode-boot/logcat-B-excerpt.txt).
- The screen shows `BUNDLE: BOOT-B`: [`screen-B.png`](poc-3-base-bytecode-boot/screen-B.png).
  The first screenshot also had a "System UI isn't responding" box from the slow emulator, the same
  box seen in POC 4. It was dismissed before the screenshot shown here.
- The control build, with A, also started with no crash.

## What this means

The MVP patch worker can diff bundles compiled with `-base-bytecode`, as POC 3 decided. Still open,
and a job for the CLI build: the CLI has to compile each release with the previous release's `.hbc`
as its base, and keep that file around.
