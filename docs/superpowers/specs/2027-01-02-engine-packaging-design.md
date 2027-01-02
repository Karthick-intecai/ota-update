# Engine packaging — design (short)

Date: 2027-01-02. Approved approach: **A — the engine is built into the React Native package.**

## Why

Found during the build 3.1 live tests. None of it is published yet, so no one is exposed, but it must be
fixed before the SDKs are:

1. **iOS:** `@ota/react-native` depends on a pod named `OTASDK` that we never publish. CocoaPods resolves
   that name to an unrelated public BLE SDK (supply-chain risk). The example app hides it with a local
   `pod 'OTASDK', :path =>` line.
2. **Android:** the package's `build.gradle` compiles the engine from `../../android/ota-sdk/...`, a repo path
   that doesn't exist inside the package. It only built because `files: ["android"]` shipped ~1,900 stale
   files from `android/build`.
3. **Swift Package Manager (React Native 0.89):** both packages mix Swift and Objective-C++ in one target,
   which SPM refuses. New RN 0.89 apps created in SPM mode can't use either package.
4. `@ota/observability` already ships its own code; it needs only item 3.

## Goals

- A customer adds `@ota/react-native` and/or `@ota/observability` from npm and builds, on CocoaPods, SPM
  and Gradle, with no extra Podfile line, no repo path and no stray pod.
- Nothing named `OTASDK` is requested from any registry.
- Monorepo development (examples, CI, tests) keeps working.

## Non-goals

- Publishing to npm, CocoaPods trunk or Maven (Phase 5).
- Standalone native (pure Swift/Kotlin) app support; only keep the native engine's own package buildable.
- Expo changes: Expo builds through CocoaPods, covered by the CocoaPods path.

## Approaches

- **A (chosen): build the engine into the React Native package.** At build/pack time a script copies the
  engine sources into `@ota/react-native` (`ios/Engine/`, `android/engine/`, git-ignored); the podspec and
  `build.gradle` compile them as part of the package. No separate engine pod or library exists, so no name
  can collide.
- **B: publish the engine as its own uniquely named pod and Maven library.** Cleaner for future pure-native
  apps, but needs trunk/Maven publishing set up now for no gain yet.

## Decisions

- Vendoring script `sdk/react-native/scripts/vendor-engine.mjs`, run by the package's `build` and `prepack`
  scripts and by CI before native builds. Copies, doesn't link (npm pack skips symlinks).
- `OtaReactNative.podspec` compiles `ios/**` including `ios/Engine/`; `s.dependency "OTASDK"` is removed;
  the fault-injection switch moves into this podspec. `OtaBridge.swift` drops `import OTASDK` (same module).
- `build.gradle` compiles `android/engine/`. `files` excludes `android/build`.
- The standalone iOS engine package is renamed `OTASDK` → `OtaUpdateEngine` (package, product, target and
  folders); `sdk/ios/OTASDK.podspec` is deleted. Type names inside stay.
- SPM: each package ships a hand-written `ios/Package.swift` with two targets: a Swift target (bridge +
  engine/core) and an Objective-C++ target (the TurboModule `.mm`) that depends on it. The bridges only call
  Objective-C → Swift, so there is no cycle. How the manifest reaches React's SPM products (RN 0.89's
  preview autolinking-plugin hook, or another way) is settled by a spike first.
- **Stop rule:** if SPM can't work without restructuring the packages beyond the two-target split, stop and
  ask; CocoaPods and Gradle fixes still ship.
- Proof: a local packed-install check (both packages packed, installed into a fresh RN 0.89 app: CocoaPods,
  SPM and Android builds), then the test app `otatestrn` goes back to SPM without the workaround and is
  re-tested live on the VM (iOS and Android).

## Left to the builder

Exact script layout, the spike's mechanism, and how the packed-install check creates its scratch app.
