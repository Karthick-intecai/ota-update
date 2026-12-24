# POC 3 results: are patches worth it, and which signing algorithm?

Run: 2026-12-24 · Branch `poc-3-measurements` · Design: `docs/superpowers/specs/2026-12-24-poc-3-measurements-design.md` · Plan: `docs/superpowers/plans/2026-12-24-poc-3-measurements.md` · Data: [`poc-3-patches.csv`](poc-3-patches.csv), [`poc-3-signing.csv`](poc-3-signing.csv) · Logs: [`poc-3-evidence/`](poc-3-evidence/) · Tools: [`poc/measure/`](../../../poc/measure/)

## 1. Decisions

Both decisions were computed by `poc/measure/src/decide.ts` from the two CSVs, using rules written as tested code (`poc/measure/src/stats.ts`) before any data existed. One rule came later: which pairs count (§2) was added after the first Hermes bytecode change showed up mid-run. The decision holds without it (§3, sensitivity). Output: [`poc-3-evidence/decide.log`](poc-3-evidence/decide.log).

| Question | Rule (fixed before measuring) | Measured | Decision |
|---|---|---|---|
| **Patches in the MVP?** | Per pair, ratio = bsdiff patch bytes ÷ `brotli -q 11` bytes of the new full bundle. The method with the lower median wins. Ship iff that median < 30%. | `-base-bytecode` median **13.8%** over 10 Android pairs (6.1%–24.0%). Plain bsdiff median 38.7%. iOS spot-check: 9.9%. A chained patch (from a phone that took the previous update as a patch) measured 8.3%. | **Yes: ship patches, built with `hermesc -base-bytecode`.** |
| **Signing algorithm for our engine?** | Keep Ed25519 iff R8-shrunk `org.bouncycastle` dex < 300 KB **and** median verify on the API 30 emulator < 20 ms. Otherwise P-256 everywhere. | BouncyCastle **36,314 B** of dex with R8. Ed25519 verify **3.28 ms** median (5 runs, 3.19–3.33 ms). | **Keep Ed25519** (BouncyCastle below Android 13, the platform from 13 up). Expo stays RSA. |

What this means in practice: a typical weekly Bluesky update downloads about **1 MB instead of about 7.5 MB**. And the extra crypto library POC 2 measured at 3.48 MB costs **36 KB** in a real (R8) build.

## 2. Patches: what was measured

**App:** Bluesky's open-source app ([`bluesky-social/social-app`](https://github.com/bluesky-social/social-app)), an Expo app with roughly weekly releases. The measured releases span three stacks: 1.129.1–1.130.0 on Expo 54 / React Native 0.81.5, 1.131.0–1.136.0 on Expo 57 / React Native 0.86.x, and 1.137.0–1.139.1 on Expo 58 / React Native 0.88.x (from each tag's `package.json`). Releases **1.129.1 to 1.139.1** (13 tags, 12 consecutive pairs). The plan asked for the 11 most recent releases; two older ones were added because two pairs turned out not to count (below).

**For each release:**
- Check out the tag and install with the app's own `pnpm` lockfile.
- Export plain JavaScript with `expo export --no-bytecode` (one bundle per export, see [`export-summary.log`](poc-3-evidence/export-summary.log)).
- Compile it with **that release's own `hermesc`** (`-emit-binary -O`). Also compile it again with `-base-bytecode=<previous release>.hbc`.
- Driver: [`poc/measure/bundle-tags.sh`](../../../poc/measure/bundle-tags.sh), log: [`bundle-run.log`](poc-3-evidence/bundle-run.log).

**For each pair** ([`measure-pairs.ts`](../../../poc/measure/src/measure-pairs.ts), [`pair.ts`](../../../poc/measure/src/pair.ts), log: [`measure-run.log`](poc-3-evidence/measure-run.log)):
- The full bundle's raw, `gzip -9` and `brotli -q 11` sizes.
- A plain bsdiff patch (old `.hbc` → new `.hbc`) and a base-bytecode patch (old `.hbc` → new `.hbc` compiled against the old one).
- How long each patch took to build (`bsdiff`) and to apply (`bspatch`), on this Intel Mac.
- **Every patch was applied and the result compared byte for byte (SHA-256) with its target.** All patches matched (`ok=true` on all 13 rows).
- Assets whose hash is new in the release (these ship as whole files, not patches).

**Pairs that don't count:** two pairs cross a **Hermes bytecode version change** (96→98 between 1.130.0 and 1.131.0, with React Native 0.81→0.86; 98→99 between 1.136.0 and 1.137.0, with 0.86→0.88). An app built with the old React Native contains a Hermes VM that **can't load the new bundle at all**, so these pairs could never ship as an update, and `-base-bytecode` can't run across them either. They're marked `eligible=false`, reported below, and left out of the medians (not counted as failures). That leaves **10 pairs that count**, as the spec asks.

Two counted pairs do include small React Native patch upgrades (1.132.0→1.133.0: 0.86.0→0.86.3; 1.137.0→1.138.0: 0.88.0→0.88.1). The bytecode version didn't change, so they patch normally (13.9% and 13.8%). In a real app, a patch upgrade changes native code and so usually also means a new store build; leaving these two out moves the median only slightly (sensitivity, §3).

**Caveat on what a "release" stands for:** Bluesky's own `runtimeVersion` policy is `appVersion`, so in Bluesky's own setup no release-to-release pair is shipped over the air. Here each release stands in for "about a week of JavaScript changes", which is the size of change an OTA update typically carries.

## 3. Patches: results

Sizes in MB (10^6 bytes); ratios are against the brotli-compressed full bundle. Times are on a 6-core Intel Mac and are indicative only.

| Pair | Platform | Full raw | Full gzip | Full brotli | Plain patch | Plain ratio | Base patch | Base ratio | Make plain / base (s) | Apply plain / base (s) | Changed assets | Counts? |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1.129.1 → 1.130.0 | android | 36.72 | 12.23 | 7.73 | 2.88 | 37.2% | 1.40 | **18.1%** | 20.1 / 19.8 | 0.7 / 0.4 | 2 (1.20 MB) | yes |
| 1.130.0 → 1.131.0 | android | 34.05 | 11.25 | 7.24 | 7.47 | 103.2% | – | – | 32.6 / – | 1.1 / – | 0 | no: RN upgrade, hermes bytecode 96->98 |
| 1.131.0 → 1.131.1 | android | 34.00 | 11.23 | 7.24 | 1.90 | 26.3% | 0.44 | **6.1%** | 14.9 / 18.2 | 0.5 / 0.4 | 0 | yes |
| 1.131.1 → 1.132.0 | android | 34.31 | 11.34 | 7.29 | 3.10 | 42.5% | 1.28 | **17.6%** | 21.4 / 19.8 | 0.8 / 0.7 | 0 | yes |
| 1.132.0 → 1.133.0 | android | 34.51 | 11.39 | 7.31 | 2.80 | 38.3% | 1.01 | **13.9%** | 23.0 / 19.7 | 0.8 / 0.7 | 0 | yes |
| 1.133.0 → 1.134.0 | android | 34.08 | 11.36 | 7.28 | 2.69 | 36.9% | 0.81 | **11.2%** | 20.8 / 19.3 | 0.7 / 0.6 | 0 | yes |
| 1.134.0 → 1.135.0 | android | 35.48 | 11.73 | 7.48 | 3.53 | 47.2% | 1.79 | **24.0%** | 41.7 / 34.7 | 1.6 / 1.9 | 0 | yes |
| 1.135.0 → 1.136.0 | android | 36.79 | 12.17 | 7.65 | 3.12 | 40.7% | 1.22 | **16.0%** | 42.7 / 41.3 | 1.8 / 1.5 | 7 (4.56 MB) | yes |
| 1.136.0 → 1.137.0 | android | 37.16 | 12.36 | 7.78 | 3.79 | 48.7% | – | – | 52.3 / – | 2.1 / – | 0 | no: RN upgrade, hermes bytecode 98->99 |
| 1.137.0 → 1.138.0 | android | 37.68 | 12.60 | 7.91 | 3.30 | 41.7% | 1.09 | **13.8%** | 134.3 / 48.5 | 2.7 / 1.5 | 1 (0.06 MB) | yes |
| 1.138.0 → 1.139.0 | android | 38.21 | 12.78 | 7.99 | 3.13 | 39.1% | 0.90 | **11.2%** | 45.4 / 58.6 | 1.9 / 1.6 | 2 (0.35 MB) | yes |
| 1.139.0 → 1.139.1 | android | 38.78 | 12.94 | 8.09 | 2.90 | 35.9% | 0.81 | **10.0%** | 23.2 / 19.0 | 0.8 / 0.6 | 1 (0.03 MB) | yes |
| 1.139.0 → 1.139.1 | ios | 38.78 | 12.93 | 8.08 | 3.02 | 37.4% | 0.80 | **9.9%** | 25.7 / 26.5 | 0.8 / 1.1 | 1 (0.03 MB) | yes |

**Spread, the 10 Android pairs that count:**

| Method | Median | Min | Max |
|---|---|---|---|
| Plain bsdiff | 38.7% | 26.3% | 47.2% |
| bsdiff with `-base-bytecode` | **13.8%** | 6.1% | 24.0% |

**Sensitivity (does the decision depend on which pairs count?):**

| Variant | `-base-bytecode` median | Plain median | Decision |
|---|---|---|---|
| As reported (10 pairs) | 13.8% | 38.7% | ship |
| Also leaving out the 2 pairs with React Native patch upgrades (8 pairs) | 13.6% | 38.2% | ship |
| Counting the 2 bytecode-change pairs too, with their plain patch as the "base" patch (12 pairs) | 15.0% | – | ship |

**Chained updates:** a phone that installed the previous update as a `-base-bytecode` patch holds that build (`1.139.0.base.hbc`), not the plain `1.139.0.hbc`. Compiling 1.139.1 against `1.139.0.base.hbc` and patching from it gave **668,446 bytes = 8.3%** of the full download, with an exact round trip ([`chain-check.log`](poc-3-evidence/chain-check.log)). Chaining doesn't make patches worse.

**iOS spot-check (1.139.0 → 1.139.1, JS export + `hermesc` only, no native build):** 9.9% with `-base-bytecode`, 37.4% plain; Android's same pair gave 10.0% and 35.9%. iOS and Android bytecode behave the same way.

## 4. Signing: what was measured and results

The demo app (`examples/rn-app`) was built three ways on the Android 11 (API 30) emulator, using opt-in Gradle properties that leave normal and CI builds unchanged ([`poc/measure/signing.sh`](../../../poc/measure/signing.sh), log: [`signing-run.log`](poc-3-evidence/signing-run.log)):

- **A:** R8 on (`-PotaMeasureR8=true`, with `-dontobfuscate` so package sizes stay readable), engine as shipped (BouncyCastle below API 33).
- **B:** R8 on, BouncyCastle never reached (`-PotaNoBouncyCastle=true`), so R8 can drop it.
- **C:** a signing bench (`-PotaBench=true`): 1,000 verifications of a real signed manifest after 100 warm-ups, per algorithm, logged at app start; run 5 times.

Both R8 builds **launched and rendered** on the emulator before their sizes were counted ([`launch-A.log`](poc-3-evidence/launch-A.log), [`launch-B.log`](poc-3-evidence/launch-B.log)).

| Measure | A (BouncyCastle) | B (no BouncyCastle) | Difference |
|---|---|---|---|
| `org.bouncycastle` dex | **36,314 B** | 0 B | 36 KB |
| All dex | 1,752,773 B | 1,724,062 B | 28.7 KB |
| APK file size | 17,374,950 B | 17,342,182 B | 32.8 KB |
| APK download size | 7,890,304 B | 7,866,792 B | 23.5 KB |
| Our engine (`dev.ota.sdk`) dex | 31,010 B | 31,881 B | – |

| Verify (API 30 emulator) | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | Median of runs |
|---|---|---|---|---|---|---|
| Ed25519 via BouncyCastle, median | 3.19 ms | 3.28 ms | 3.33 ms | 3.33 ms | 3.27 ms | **3.28 ms** |
| Ed25519 via BouncyCastle, p95 | 4.14 ms | 5.39 ms | 4.45 ms | 5.55 ms | 4.96 ms | – |
| P-256 (platform), median | 0.30 ms | 0.31 ms | 0.32 ms | 0.32 ms | 0.32 ms | 0.32 ms |

(Data: [`poc-3-signing.csv`](poc-3-signing.csv), [`bench.log`](poc-3-evidence/bench.log).)

**The P-256 verifier exists anyway.** `P256Verifier` (Kotlin, platform JCA, raw 64-byte `r||s` signature and 65-byte uncompressed key) passes the shared vectors in `sdk/test-vectors/p256.json`, including a flipped signature, a flipped message and the high-s twin of a valid signature. It isn't wired in. It's there if a future platform or policy needs P-256.

## 5. Surprises

1. **R8 removes 99% of BouncyCastle.** POC 2's 3.48 MB was an unshrunk build. The engine only touches the Ed25519 verifier, so R8 keeps 36 KB.
2. **One bench run alone would have flipped the signing decision.** The first bench launch right after the emulator booted measured Ed25519 at **41.8 ms** median (P-256: 0.61 ms median but 38.1 ms p95), above the 20 ms limit. Four minutes later it was 3.96 ms, and the five recorded runs were 3.19–3.33 ms. The script now always runs the bench 5 times and the decision uses the median of runs. The two early runs are kept in [`bench-early-runs.log`](poc-3-evidence/bench-early-runs.log), transcribed from the session because the script's own log of them was overwritten.
3. **Plain bsdiff on Hermes bytecode isn't good enough.** Its median (38.7%) fails the 30% rule; only `-base-bytecode` passes. With `-base-bytecode`, `hermesc` lays out the new release's bytecode to match the old release where it can, so unchanged code stays byte-identical and the diff only sees real changes.
4. **Hermes bytecode version changes break patching completely.** They came with React Native minor upgrades (0.81→0.86, 0.86→0.88). Across one, the plain patch was **103%** of the full download (1.130.0 → 1.131.0), and `-base-bytecode` can't run at all. React Native patch upgrades (0.86.0→0.86.3, 0.88.0→0.88.1) kept the bytecode version and patched normally.
5. **bsdiff output doesn't compress further.** Brotli on a patch saves almost nothing (bsdiff already compresses with bzip2). So the patch file is served as is.
6. **Assets can outweigh the patch.** In 1.135.0 → 1.136.0 the bytecode patch was 1.22 MB, but 7 changed assets added 4.56 MB.
7. **Builds are reproducible, given the same build path.** Rebuilding 1.130.0 and 1.131.0 in separate runs gave byte-identical `.hbc` files (same SHA-256). A rebuild of 1.139.1 in a differently named folder came out 10 bytes different (a 252-byte patch), because the export folder name ends up in the bytecode. A server that rebuilds a base must use a fixed build path ([`chain-check.log`](poc-3-evidence/chain-check.log)).
8. **Bluesky's own build needed three workarounds** (all in the driver): compile translations explicitly (the app skips that step when `CI` is set), clear Metro's cache per export (a stale cache broke an older tag), and a clean `node_modules` when installing an older tag over a newer one (a tool lost its execute bit).

## 6. What this means for the MVP

- **Patch worker:** build patches **at publish time, not per request**. bsdiff took 15–134 s and a lot of memory per 34–39 MB bundle on this Mac, far too slow for a request path (POC 1's server built them on request, which is fine only for a POC).
- **Base selection:** compile each new release **once, with `-base-bytecode` against the previous release's canonical build** on the same runtime version, and make that output the release's **one canonical binary**: it's both the full download and the base for the next release. That avoids several different binaries of the same release in the field (the chain check, §3, shows this works and gives 8.3%). Devices further behind get a plain patch or the full bundle, whichever is smaller (only one-release gaps were measured; plain patches across one release were about 39%).
- **Embedded bundle as a base:** the first update after a store install patches from the bundle inside the app, so the pipeline must keep each store build's embedded `.hbc` (as POC 1 found for Expo).
- **Runtime-version boundaries:** a React Native upgrade is a new runtime version. No patches across it (across a bytecode change, the old app can't even load the new bundle); the store build carries the new bundle.
- **Always keep the full bundle** as a fallback, and let the server pick whichever is smaller. A patch that fails its hash check falls back to the full download.
- **Count assets separately.** Patching `.hbc` doesn't help when assets change; asset dedup by hash (already in the manifest) is the lever there.
- **Signing:** keep Ed25519 for our own engine (BouncyCastle below Android 13, platform crypto from 13 up). **Expo keeps RSA** (`expo-updates` only supports RSA), so the platform manages two kinds of keys: one Ed25519 key per app for bare React Native, one RSA key per app for Expo. Key storage, rotation and the CLI must treat them as two key types from the start.

## 7. Open questions

- **Must verify before building the patch worker: does a `-base-bytecode` build run correctly in an app?** Every `-base-bytecode` output here was measured and round-tripped, but none was loaded into a running app. Boot one in the demo app (and run its tests) before the pipeline depends on it.
- **Patch apply time on real phones.** `bspatch` took 0.4–2.7 s on this Mac, and bsdiff needs memory proportional to the file sizes. A low-end Android phone may be several times slower; measure on real devices before choosing a size threshold above which the device downloads the full bundle instead.
- **Patch build cost at scale.** 15–134 s per patch is fine for one release, but a matrix of bases × platforms × apps needs a queue and limits. Faster diffing (e.g. `zstd --patch-from`) wasn't measured.
- **Other apps.** Bluesky is one large app; smaller apps, or apps with frequent large asset changes, may see different ratios. The tooling in `poc/measure` can be pointed at another repo.
- **iOS signing speed** wasn't measured: iOS uses CryptoKit's Curve25519, which is built in, so the question didn't apply.
