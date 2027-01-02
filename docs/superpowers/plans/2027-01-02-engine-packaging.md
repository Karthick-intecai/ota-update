# Engine Packaging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `@ota/react-native` and `@ota/observability` install from their packed tarballs and build on CocoaPods, Swift Package Manager and Gradle with no repo paths and no `OTASDK` pod.

**Architecture:** The engine's iOS and Android sources are copied into `@ota/react-native` at build/pack time and compiled as part of it. Both packages ship a hand-written `ios/Package.swift` that splits Swift and Objective-C++ into two targets.

**Tech Stack:** Node (vendoring script, vitest), CocoaPods podspecs, SwiftPM manifests, Gradle, React Native 0.89.1.

**Spec:** `docs/superpowers/specs/2027-01-02-engine-packaging-design.md`

## Global Constraints

- React Native 0.89.1; iOS deployment target 15.1; Swift 5.9; JDK 17.
- No package may depend on, or cause CocoaPods to fetch, a pod named `OTASDK`.
- Vendored copies (`sdk/react-native/ios/Engine/`, `sdk/react-native/android/engine/`) are git-ignored and regenerated; never edited by hand.
- Packed tarballs must not contain `android/build`, `.build`, `node_modules` or `Package.resolved` of a dev build.
- Fault injection (`OTA_FAULT_INJECTION`) keeps working on both platforms for the torture harness.
- Don't touch the user's other simulator apps or containers; stop only processes you started.
- SPM stop rule: if the spike shows SPM needs more than the two-target split per package, stop and ask.

## Review Focus

1. A stale vendored copy after editing the engine — `build` must re-copy (delete, then copy), never merge.
2. A tarball that still carries build output — the pack test must fail on any `build/` path.
3. Release builds on Android with R8 — engine classes must survive (`consumer-rules` unchanged or added).
4. CocoaPods `use_frameworks!` apps — the podspec must still define a module (Swift + `.mm` in one pod).
5. An app that has only `@ota/observability` (no engine) in SPM mode — its manifest must not need the engine.

---

### Task 1: Vendor the engine into `@ota/react-native` (iOS + Android)

**Files:**
- Create: `sdk/react-native/scripts/vendor-engine.mjs`, `sdk/react-native/test/pack.test.ts`
- Modify: `sdk/react-native/package.json` (`build`, `prepack`, `vendor-engine` scripts; `files`), `sdk/react-native/OtaReactNative.podspec`, `sdk/react-native/ios/OtaBridge.swift`, `sdk/react-native/android/build.gradle`, `.gitignore`, `examples/rn-app/ios/Podfile`, `.github/workflows/ci.yml`

**Interfaces:**
- Produces: `node scripts/vendor-engine.mjs` (cwd `sdk/react-native`) → replaces `ios/Engine/` with `../ios/Sources/<engine target>/**/*.swift` and `android/engine/` with `../android/ota-sdk/src/main/kotlin/**`. Task 2 changes the iOS source folder name; the script reads it from one constant.

- [ ] **Step 1: Write the failing test** `sdk/react-native/test/pack.test.ts`: runs the vendor script, then `npm pack --dry-run --json` in `sdk/react-native`, and asserts:
  - some file matches `^ios/Engine/.+\.swift$` and includes `ios/Engine/OTAEngine.swift` (or the engine's entry file name, as it exists);
  - some file matches `^android/engine/.+\.kt$`;
  - no file matches `(^|/)build/`;
  - `OtaReactNative.podspec` text has no `OTASDK`;
  - `ios/OtaBridge.swift` has no `import OTASDK`.
- [ ] **Step 2: Run it** — `pnpm --filter @ota/react-native exec vitest run test/pack.test.ts`. Expected: FAIL (script missing).
- [ ] **Step 3: Implement** the script (rm -rf then copy); `build` = `node scripts/vendor-engine.mjs && tsc -p tsconfig.build.json`; `prepack` runs the script; `files` lists `ios/*.swift`, `ios/*.mm`, `ios/Engine`, `android/build.gradle`, `android/src`, `android/engine` (no bare `android`). Podspec: `source_files = "ios/**/*.{h,m,mm,swift}"`, drop `s.dependency "OTASDK"`, add the `OTA_FAULT_INJECTION` xcconfig block from `sdk/ios/OTASDK.podspec`. Bridge: remove `import OTASDK`. Gradle: `engineDir = file("engine")`. `.gitignore` the two vendored folders. Example Podfile: delete the `OTASDK` line. CI: in the `ios` and `android` jobs, add `pnpm --filter @ota/react-native run vendor-engine` after `pnpm install`.
- [ ] **Step 4: Run the test** — Expected: PASS. Then `cd examples/rn-app/ios && pod install` → Expected: no `OTASDK` in `Podfile.lock`; `xcodebuild … -scheme OtaRnExample -configuration Debug -destination 'generic/platform=iOS Simulator' build -quiet` → exit 0; `cd examples/rn-app/android && ./gradlew assembleRelease` → BUILD SUCCESSFUL.
- [ ] **Step 5: Commit** `fix(rn): ship the OTA engine inside @ota/react-native`.

### Task 2: Rename the standalone iOS engine package

**Files:**
- Move: `sdk/ios/Sources/OTASDK` → `sdk/ios/Sources/OtaUpdateEngine`, `sdk/ios/Tests/OTASDKTests` → `sdk/ios/Tests/OtaUpdateEngineTests`
- Modify: `sdk/ios/Package.swift`, test files' `@testable import`, root `package.json` (`sdk:ios:test` scheme), `sdk/react-native/scripts/vendor-engine.mjs` (source folder constant)
- Delete: `sdk/ios/OTASDK.podspec`

- [ ] **Step 1:** Change the pack test's expectation to also assert the script's iOS source folder is `Sources/OtaUpdateEngine` (read from the script), run it → FAIL.
- [ ] **Step 2:** `git mv` the folders; package, product and target named `OtaUpdateEngine`; test target `OtaUpdateEngineTests`; update imports; delete the podspec; update the script constant and the root script's scheme.
- [ ] **Step 3:** Run `cd sdk/ios && swift test` → all pass; the pack test → PASS; `grep -rn "OTASDK" --exclude-dir=node_modules --exclude-dir=build sdk examples .github package.json` → only type names inside the engine sources (e.g. `enum OTASDK`) remain.
- [ ] **Step 4: Commit** `refactor(ios): rename the standalone engine package to OtaUpdateEngine`.

### Task 3: SPM spike (decides Task 4's mechanism)

**Files:** scratch only (`/private/tmp/claude-501/s/008159134997/scratchpad/spm-spike/`), plus a ledger note.

- [ ] **Step 1:** Create a fresh RN 0.89.1 app in SPM mode in the scratch folder (the same way `otatestrn` was made) and add the two packages from packed tarballs.
- [ ] **Step 2:** Hand-write `ios/Package.swift` for `@ota/react-native` in the installed copy: Swift target (bridge + `Engine/`) and Objective-C++ target (`OtaModule.mm`) depending on it and on React's products. Try, in order: (a) React's products reachable from a self-managed manifest as RN documents; (b) RN 0.89's `spm.autolinkingPlugin` in `react-native.config.js` using `context.react`; (c) any other RN-supported route found in `node_modules/react-native/scripts/spm/`.
- [ ] **Step 3:** Success = `npx react-native spm update` succeeds and the app builds for the simulator and runs the bridge (`OtaBridge`) and codegen spec (`OtaSpec`). Record the working mechanism as `Task 3: Ruling: SPM mechanism = …` in the ledger, including how `OtaReactNative-Swift.h` is imported in SPM mode.
- [ ] **Step 4:** If no route works without restructuring beyond two targets: **stop and ask** (stop rule). Tasks 1, 2 and 5 can still ship.

### Task 4: Ship `ios/Package.swift` in both packages

**Files:**
- Create: `sdk/react-native/ios/Package.swift`, `sdk/observability/ios/...` manifest per Task 3's ruling (note `sdk/observability/ios/Package.swift` already exists for `swift test` of the core — keep that working; place the RN manifest where RN looks for it without breaking `swift test`), and any plugin file Task 3's ruling needs.
- Modify: both packages' `files` and `react-native.config.js` as needed; the two `.mm` files' Swift-header imports (add the SPM form inside the existing `__has_include` chain).
- Test: extend `sdk/react-native/test/pack.test.ts` and add `sdk/observability/test/pack.test.ts`: the tarball contains the manifest; the manifest declares two targets; no `.swift` and `.mm` share a target path.

- [ ] **Step 1:** Write the pack-test assertions → run → FAIL.
- [ ] **Step 2:** Add the manifests and wiring per the ruling; `@ota/observability`'s Swift target depends on KSCrash 2.6.1 through SPM (`https://github.com/kstenerud/KSCrash`, exact `2.6.1`).
- [ ] **Step 3:** Pack tests → PASS; `cd sdk/observability/ios && swift test` → still 36/36; CocoaPods example build from Task 1 Step 4 → still exit 0.
- [ ] **Step 4: Commit** `feat: Swift Package Manager support for both React Native packages`.

### Task 5: Packed-install check

**Files:**
- Create: `scripts/check-packed-install.sh`, section in `sdk/react-native/README.md` ("Installing").

- [ ] **Step 1:** Script: packs both packages to a scratch dir; reuses (or creates once) a scratch RN 0.89.1 app; installs the tarballs; runs (1) CocoaPods mode: `pod install` then asserts `Podfile.lock` has no `OTASDK` and builds for the simulator; (2) SPM mode (unless Task 3 stopped): `npx react-native spm update` and builds; (3) Android: `./gradlew assembleRelease`. Prints one `✓`/`✗` line per check; exits non-zero on any `✗`. Local only (too slow for CI); README says so.
- [ ] **Step 2:** Run it → Expected: all `✓`.
- [ ] **Step 3: Commit** `test: packed-install check for the React Native packages`.

### Task 6: Live re-test with the test app (VM)

**Files:** `docs/research/poc/phase-3-1-crash-sdk.md` (append "Engine packaging re-test").

- [ ] **Step 1:** `otatestrn`: restore its SPM iOS project (`git checkout -- ios` in that repo, then remove the `OTASDK` Podfile line if still present), install both new tarballs, `npx react-native spm update` (or CocoaPods if Task 3 stopped).
- [ ] **Step 2:** Ask the user to start the VM and unseal. Then iOS simulator and Android emulator: normal session, crash via the launch flag / button, reopen; check events and sessions on the VM; publish one OTA update with `ota release` and confirm the engine applies it (update id on the next crash).
- [ ] **Step 3:** Record the results; commit `docs: engine packaging live re-test`.

## Final checks

- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` → exit 0.
- `cd sdk/ios && swift test`; `cd sdk/observability/ios && swift test`; `cd sdk/android && ./gradlew test ktlintCheck` → exit 0.
- `bash scripts/check-packed-install.sh` → all `✓`.
