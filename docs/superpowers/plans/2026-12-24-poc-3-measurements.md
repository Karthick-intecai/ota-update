# POC 3: Patch Sizes and Signing Algorithm Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure bsdiff patch sizes across 10 real consecutive releases of Bluesky's `social-app`, and the R8-shrunk cost and speed of Ed25519 (BouncyCastle) vs P-256 on Android, then record both decisions by the rules fixed in the spec.

**Architecture:**
- **`poc/measure`:** a small Node 24 TypeScript package (type stripping, Vitest, like `poc/rn-server`). It holds the pure maths (sizes, ratios, medians, the two decision rules), a pair-measurement step that shells out to `bsdiff`/`bspatch`/`brotli`/`gzip`, and a bash driver that builds each Bluesky tag's Hermes bytecode with that tag's own `hermesc`.
- **Signing:** a P-256 verifier in the Kotlin engine (`P256Verifier`, raw `r||s` + raw uncompressed point), Node-generated vectors in `sdk/test-vectors/p256.json`, and a measurement-only signing bench in the demo app, switched on by Gradle properties. R8 builds are made only for measurement.

**Tech Stack:** Node 24 + TypeScript (type stripping) + Vitest; bash, git, Bluesky's own package manager and Expo CLI, `hermesc`, `bsdiff`/`bspatch`, `brotli`, `gzip`; Kotlin (JUnit 4) in `sdk/android/ota-sdk`; `apkanalyzer`; Android 11 (API 30) emulator.

**Spec:** `docs/superpowers/specs/2026-12-24-poc-3-measurements-design.md`

## Global Constraints

- App: **Bluesky `social-app`**, its 11 most recent release tags that build (10 consecutive pairs). A tag that won't install or bundle within 20 minutes is skipped and recorded; the pair then spans one extra release. Fallback app: `mattermost/mattermost-mobile`.
- **Each tag's bytecode is compiled with that tag's own `hermesc`** (`-emit-binary -O`), from a plain-JS Expo export (bytecode off).
- **Patch ratio, fixed before the first run:** per pair, `bsdiff output bytes ÷ brotli -q 11 bytes of B's plain .hbc`. Per method (plain, base-bytecode), the median ratio across pairs. "Better" = the method with the lower median. **Patches in the MVP iff that median < 0.30.**
- **Signing rule:** keep Ed25519 iff R8-shrunk `org.bouncycastle` dex < **300 KB** *and* median verify on the API 30 emulator < **20 ms**. Otherwise P-256 everywhere. Expo stays RSA.
- **P-256 wire format:** signature = 64-byte `r || s`; public key = 65-byte uncompressed point `04||x||y`; both base64. Vectors made by Node with `dsaEncoding: 'ieee-p1363'`. Android only in this POC.
- **iOS spot-check:** latest pair only, JS export for iOS + `hermesc`, no native iOS build.
- **Disk:** ~9 GB free. One clone of the app outside the repo, reinstalled per tag. Free space first (my old POC build outputs only). Stop a tag rather than fill the disk (abort below 3 GB free).
- **Measurement builds are opt-in:** R8 and the bench are switched on only by Gradle properties (`-PotaMeasureR8=true`, `-PotaBench=true`, `-PotaNoBouncyCastle=true`); normal and CI builds are unchanged.
- **Evidence:** every number in the write-up traces to `docs/research/poc/poc-3-*.csv` or a committed log.

## Review Focus

1. **`bspatch` output differs from the target `.hbc`:** the pair is marked failed and excluded from the median, never silently counted. Test in Task 2.
2. **A pair where `B.hbc` is smaller than or equal to its patch** (a release that rewrote everything): the ratio is ≥ 1 and is counted, not dropped. Test in Task 2.
3. **An even number of pairs** (e.g. a skipped tag leaves 9 or 10): the median is the mean of the two middle values. Test in Task 1.
4. **The tag's `hermesc` isn't where expected** (RN 0.88 vs our 0.89 layouts differ): the driver searches both known paths and fails loudly rather than falling back to our own `hermesc`. Checked in Task 3's smoke step.
5. **R8 strips something the engine needs at runtime** (reflection, JSON): the R8 measurement APK must still pass a launch on the emulator (`OTA_RENDERED` logged) before its sizes count. Checked in Task 5.

---

### Task 1: `poc/measure` package and the decision maths

**Files:**
- Create: `poc/measure/package.json`, `poc/measure/tsconfig.json`, `poc/measure/README.md`, `poc/measure/src/stats.ts`, `poc/measure/test/stats.test.ts`
- Modify: `pnpm-workspace.yaml` (add `poc/measure`), `eslint.config.*` only if the new package needs including like `poc/rn-server`

**Interfaces:**
- Produces (`src/stats.ts`):
  - `median(xs: number[]): number` (throws on empty)
  - `interface PairRow { pair: string; ok: boolean; fullBrotli: number; plainPatch: number; basePatch: number }`
  - `ratios(rows: PairRow[]): { plain: number[]; base: number[] }` (only `ok` rows; ratio = patch ÷ fullBrotli)
  - `decidePatches(rows: PairRow[]): { method: 'plain' | 'base'; medianRatio: number; ship: boolean }` (lower median wins; `ship` iff `medianRatio < 0.30`; ties go to `plain`)
  - `decideSigning(bcDexBytes: number, ed25519MedianMs: number): 'ed25519' | 'p256'` (`ed25519` iff `bcDexBytes < 300_000 && ed25519MedianMs < 20`)

- [ ] **Step 1:** Scaffold the package from `poc/rn-server`'s `package.json`/`tsconfig.json` (name `@ota/poc-measure`, no runtime dependencies), add it to `pnpm-workspace.yaml`, `pnpm install`.
- [ ] **Step 2: Write the failing tests** in `test/stats.test.ts`:
  - `median([3,1,2]) === 2`; `median([4,1,3,2]) === 2.5`; `median([])` throws
  - `ratios` drops `ok: false` rows and divides by `fullBrotli`
  - `decidePatches`: plain medians `[0.1,0.2,0.3]` vs base `[0.05,0.1,0.2]` → `{ method: 'base', medianRatio: 0.1, ship: true }`
  - `decidePatches`: median exactly `0.30` → `ship: false`
  - `decidePatches`: a ratio ≥ 1 row is counted (median of `[0.2, 1.4, 0.25]` is `0.25`)
  - `decideSigning(299_999, 19.9) === 'ed25519'`; `decideSigning(300_000, 1) === 'p256'`; `decideSigning(10_000, 20) === 'p256'`
- [ ] **Step 3:** Run `pnpm --filter @ota/poc-measure test`. Expected: FAIL (module not found).
- [ ] **Step 4:** Implement `src/stats.ts`.
- [ ] **Step 5:** Run `pnpm --filter @ota/poc-measure test && pnpm --filter @ota/poc-measure typecheck && pnpm --filter @ota/poc-measure lint`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(poc-3): measure package with the patch and signing decision rules`.

### Task 2: Pair measurement

**Files:**
- Create: `poc/measure/src/pair.ts`, `poc/measure/src/measure-pairs.ts` (CLI), `poc/measure/test/pair.test.ts`

**Interfaces:**
- Consumes: `PairRow` (Task 1).
- Produces:
  - `measurePair(a: string, b: string, bBase: string, workDir: string): Promise<PairMeasurement>` where `PairMeasurement` has `fullRaw, fullGzip, fullBrotli, plainPatch, plainPatchBrotli, basePatch, basePatchBrotli, plainMakeMs, plainApplyMs, baseMakeMs, baseApplyMs, ok` (bytes and ms; `ok` false if either `bspatch` output isn't byte-identical to its target).
  - CLI `node src/measure-pairs.ts <hbcDir> <out.csv> [--assets <dir>]`: reads `<tag>.hbc` and `<tag>.base.hbc` in tag order from `<hbcDir>/tags.txt`, writes one CSV row per consecutive pair: `pair,platform,full_raw,full_gzip,full_brotli,plain_patch,plain_patch_brotli,base_patch,base_patch_brotli,plain_make_ms,plain_apply_ms,base_make_ms,base_apply_ms,assets_changed,assets_changed_bytes,ok`.
  - Assets: per tag `<hbcDir>/<tag>.assets.tsv` (`sha256\tbytes\tpath`); `assets_changed` = paths in B whose hash is new vs A.

- [ ] **Step 1: Write the failing tests** with small generated fixture files in a temp dir:
  - a 200 KB random `a`, `b` = `a` with 1 KB changed: `plainPatch` < 10% of `fullRaw`, `ok: true`, all byte counts > 0
  - a corrupted patch path: `ok: false` (inject by passing a `bBase` whose patch is applied against the wrong base, or a test hook that flips a byte in the patch before `bspatch`)
  - `b` unrelated random data: `plainPatch` ≥ `fullBrotli` still returns a row (ratio ≥ 1 kept)
  - asset diff: two TSVs with one changed hash → `assets_changed 1`, bytes = that asset's size
- [ ] **Step 2:** Run tests. Expected: FAIL.
- [ ] **Step 3:** Implement with `node:child_process` `execFile` for `bsdiff`, `bspatch`, `brotli -q 11 -c`, `gzip -9 -c`; timings via `performance.now()`; compare with SHA-256.
- [ ] **Step 4:** Run `pnpm --filter @ota/poc-measure test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(poc-3): pair measurement (sizes, timings, bspatch round-trip)`.

### Task 3: Build Bluesky's tags and measure

**Files:**
- Create: `poc/measure/bundle-tags.sh`, `docs/research/poc/poc-3-patches.csv`, `docs/research/poc/poc-3-evidence/bundle-run.log`
- Modify: `poc/measure/README.md` (how to re-run)

**Interfaces:**
- Consumes: `measure-pairs.ts` (Task 2).
- Produces: `<hbcDir>/tags.txt`, `<tag>.hbc`, `<tag>.base.hbc`, `<tag>.assets.tsv` per tag.

- [ ] **Step 1: Free disk:** delete only my earlier POC build outputs (`examples/rn-app/ios/build/dd-*`, `examples/rn-app/android/app/build`, `poc/expo-apps/*/android/app/build`, `poc/expo-apps/*/ios/build`). Record free space before and after. Expected: ≥ 15 GB free, or a ruling if not.
- [ ] **Step 2:** Write `bundle-tags.sh <platform> <workDir> <hbcDir> <tag...>`: one shallow clone in `<workDir>` (outside the repo); per tag: fetch and check out the tag, install with the app's lockfile, `npx expo export --platform <p> --no-bytecode --output-dir <tmp>`, locate the tag's `hermesc` (search `node_modules/hermes-compiler/hermesc/osx-bin/hermesc` then `node_modules/react-native/sdks/hermesc/osx-bin/hermesc`; fail loudly if neither), compile `<tag>.hbc` and (from the second tag on) `<tag>.base.hbc` with `-base-bytecode=<prev>.hbc`, write `<tag>.assets.tsv` from the export's assets, append the tag to `tags.txt`. Per-tag 20-minute limit; abort if free disk < 3 GB. Log every step with timestamps.
- [ ] **Step 3: Smoke:** run it for the newest 2 tags on Android. Expected: two `.hbc` files starting with the Hermes magic `c6 1f bc 03`, one `.base.hbc`, `tags.txt` with 2 lines; `measure-pairs.ts` writes one `ok=true` row.
- [ ] **Step 4:** Run the full 11 tags on Android, then the iOS spot-check (newest 2 tags, `--platform ios`). Write `poc-3-patches.csv` (10 Android rows + 1 iOS row) and keep the driver's log as `bundle-run.log`.
- [ ] **Step 5:** Check: ≥ 10 Android rows with `ok=true`, or a ruling explaining skipped tags. Delete the clone's `node_modules` afterwards to give the disk back.
- [ ] **Step 6:** Commit: `docs(poc-3): Bluesky patch measurements`.

### Task 4: P-256 verifier and vectors

**Files:**
- Create: `poc/measure/scripts/gen-p256-vectors.ts`, `sdk/test-vectors/p256.json`, `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/P256.kt`, `sdk/android/ota-sdk/src/test/kotlin/dev/ota/sdk/P256Test.kt`
- Modify: `sdk/test-vectors/README.md` (list `p256.json` as Android-only for now, and `unsafe-manifests.json`)

**Interfaces:**
- Produces: `object P256Verifier { fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean }` — `publicKey` 65 bytes (`0x04||x||y`), `signature` 64 bytes (`r||s`); never throws; converts to SPKI + DER internally for JCA `SHA256withECDSA`.
- `p256.json`: `{ note, publicKeyB64, cases: [{ name, messageB64, signatureB64, valid }] }` with: a real manifest payload (valid), empty message (valid), flipped signature byte (invalid), flipped message byte (invalid), a signature with `s` replaced by `n - s` (valid under JCA's ECDSA: note the result as found), wrong key length handled by a separate unit test.

- [ ] **Step 1:** Write `gen-p256-vectors.ts` (Node `crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })`, `sign('sha256', msg, { key, dsaEncoding: 'ieee-p1363' })`, export the raw point from the JWK `x`/`y`), run it once, commit the output (ECDSA is randomized, so the file is generated once, not reproducibly).
- [ ] **Step 2: Write the failing tests** in `P256Test.kt`: every `p256.json` case gives its `valid` value; a 64-byte key and a 63-byte signature return false without throwing.
- [ ] **Step 3:** Run `cd sdk/android && ./gradlew :ota-sdk:testDebugUnitTest --tests 'dev.ota.sdk.P256Test'`. Expected: FAIL (unresolved `P256Verifier`).
- [ ] **Step 4:** Implement `P256.kt`: SPKI = fixed 26-byte P-256 prefix `3059301306072a8648ce3d020106082a8648ce3d030107034200` + point; DER = `SEQUENCE{INTEGER r, INTEGER s}` with leading-zero handling.
- [ ] **Step 5:** Run `cd sdk/android && ./gradlew test ktlintCheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(poc-3): P-256 verifier with raw r||s signatures and shared vectors`.

### Task 5: Signing measurements (R8 size and verify speed)

**Files:**
- Create: `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/SigningBench.kt`, `poc/measure/signing.sh`, `docs/research/poc/poc-3-signing.csv`, `docs/research/poc/poc-3-evidence/signing-run.log`
- Modify: `examples/rn-app/android/app/build.gradle` (opt-in `otaMeasureR8` → `minifyEnabled true` + `measure-r8.pro`), `examples/rn-app/android/app/measure-r8.pro` (create: `-dontobfuscate`), `sdk/react-native/android/build.gradle` (opt-in `otaBench`, `otaNoBouncyCastle` → BuildConfig booleans `OTA_BENCH`, `OTA_NO_BOUNCYCASTLE`), `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/Ed25519.kt` (`Ed25519s.forSdk` returns `PlatformEd25519` when `OTA_NO_BOUNCYCASTLE`), `examples/rn-app/android/app/src/main/java/dev/ota/example/rn/MainApplication.kt` (start `SigningBench` on a background thread when `OTA_BENCH`)

**Interfaces:**
- Consumes: `P256Verifier` (Task 4), `BouncyCastleEd25519`, `PlatformEd25519`.
- Produces: `object SigningBench { fun run(): String }` — 100 warm-up + 1,000 timed verifies per available algorithm over a fixed ~700-byte payload (constants generated alongside `p256.json`), logs `OTA_BENCH alg=<ed25519-bc|ed25519-platform|p256> median_us=<n> p95_us=<n>` per algorithm (platform Ed25519 only on API ≥ 33).
- Note: `BuildConfig` booleans default false, so normal and CI builds compile exactly as before. The engine module's own `sdk/android` build (standalone CI job) has no such BuildConfig: give `Ed25519s` a constructor-free check that compiles in both (e.g. a `@JvmStatic var` set from the bridge), and record the mechanism as a ruling.

- [ ] **Step 1:** Write a unit test `SigningBenchTest` (JVM): `SigningBench.run()` returns lines for `ed25519-bc` and `p256` with positive numbers. Run, expect FAIL; implement `SigningBench`; run, expect PASS.
- [ ] **Step 2:** Add the opt-in Gradle switches. Check a default `assembleRelease` is unchanged: same `apkanalyzer dex packages` totals as before the change (± 0).
- [ ] **Step 3:** `signing.sh` builds three release APKs (x86_64, `-PotaServerUrl=http://10.0.2.2:4200`):
  - **A** `-PotaMeasureR8=true` (Ed25519 with BouncyCastle)
  - **B** `-PotaMeasureR8=true -PotaNoBouncyCastle=true` (no BouncyCastle reachable)
  - **C** `-PotaBench=true` (no R8; the bench needs every verifier)
  For A and B: install on the API 30 emulator, launch, require `OTA_RENDERED` (Review Focus 5), then record `apkanalyzer apk file-size`, `download-size`, and `dex packages --defined-only` bytes for `org.bouncycastle` and `dev.ota.sdk`. For C: install, launch, collect the `OTA_BENCH` lines.
- [ ] **Step 4:** Write `poc-3-signing.csv` (`metric,variant,value,unit,method`) and keep `signing-run.log`.
- [ ] **Step 5:** Run `cd sdk/android && ./gradlew test ktlintCheck` and the root `pnpm lint && pnpm typecheck && pnpm test`. Expected: PASS.
- [ ] **Step 6:** Commit: `docs(poc-3): signing size and speed measurements`.

### Task 6: Write-up, decisions, roadmap

**Files:**
- Create: `docs/research/poc/poc-3-measurements.md`, `poc/measure/src/decide.ts` (CLI printing both decisions from the two CSVs using `decidePatches`/`decideSigning`)
- Modify: `docs/ROADMAP.md`

**Interfaces:**
- Consumes: `poc-3-patches.csv`, `poc-3-signing.csv`, Task 1's functions.

- [ ] **Step 1:** Write `decide.ts`; run `node poc/measure/src/decide.ts docs/research/poc/poc-3-patches.csv docs/research/poc/poc-3-signing.csv` and keep its output as `docs/research/poc/poc-3-evidence/decide.log`.
- [ ] **Step 2:** Write `poc-3-measurements.md`: both decisions (as printed by `decide.ts`), the pair table (raw/gzip/brotli full, both patch methods, ratio, make/apply times, changed assets), median and spread, the iOS spot-check, the signing table, surprises, MVP implications (patch worker design, base selection, which signing algorithm, what Expo's RSA means for key management), open questions. Every number links to a CSV.
- [ ] **Step 3:** Add a **POC 3 outcome** note under the Phase 1 table in `docs/ROADMAP.md`.
- [ ] **Step 4:** Run the root `pnpm lint && pnpm typecheck && pnpm test`, `cd sdk/android && ./gradlew test ktlintCheck`, `cd sdk/ios && swift test`. Expected: all PASS.
- [ ] **Step 5:** Commit: `docs(poc-3): results write-up and roadmap decisions`.

## POC 3 exit check

- `poc-3-patches.csv`: ≥ 10 Android pairs with `ok=true` (or ledgered skips), plus 1 iOS row.
- `poc-3-signing.csv`: R8 sizes for variants A and B (both launched), bench medians for `ed25519-bc` and `p256`.
- `decide.log` matches the decisions in the write-up and the roadmap.
- CI green, including the new `poc/measure` tests and `P256Test`.
