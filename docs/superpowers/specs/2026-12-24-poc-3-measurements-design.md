# POC 3: patch sizes and signing algorithm — design

Date: 2026-12-24 · Roadmap: Phase 1, POC 3 (`docs/ROADMAP.md`) · Follows POC 1 (`docs/research/poc/poc-1-expo-update-server.md`) and POC 2 (`docs/research/poc/poc-2-rn-update-engine.md`)

## Intent

Settle two open questions with measurements before the MVP's release pipeline and device engine are designed around them:

1. **Are patches worth it?** Is a bsdiff patch between two consecutive *real* releases small enough, compared with simply downloading the compressed full bundle, to justify a patch worker, per-base patch storage and the extra client code path?
2. **Which signing algorithm for our own engine?** Ed25519 needs a bundled library (BouncyCastle) on Android below 13 (API 33). P-256 ECDSA is built into every Android version and into iOS CryptoKit. Is BouncyCastle's real cost (with R8 shrinking, as real apps ship) acceptable?

POC 1 showed patches *work* (one-word change: 322 bytes vs 1.5 MB). It did not show what real releases look like: real releases touch many modules, and Hermes bytecode can reshuffle between builds. POC 2 measured BouncyCastle at 3.48 MB of dex, but only because the demo app doesn't run R8.

## Goals (pass criteria)

1. **Patch measurements** for at least **10 consecutive release pairs** of one large open-source React Native app, on Android, each with every number in the measurement list below.
2. **Signing measurements** on Android: R8-shrunk size of Ed25519-via-BouncyCastle and of P-256-via-platform-JCA, and verify time for each on an Android 11 (API 30) emulator.
3. **Both decisions recorded** in `docs/ROADMAP.md`, made by the rules below, with every number traceable to a committed CSV.

## Decision rules (agreed before measuring)

- **Patches:** patches go into the MVP if the **median** patch is **under 30%** of the brotli-compressed full bundle, for the better of the two patch methods (plain or `-base-bytecode`). Otherwise the MVP ships full bundles only (compressed by the CDN), and patches move to V1.
  - **Exact formula (my call, fixed before the first run):** per pair, `ratio = bsdiff output bytes (as produced; bsdiff already compresses with bzip2, and that file is what a server would send) ÷ brotli -q 11 bytes of B's plain .hbc (the full bundle a server would otherwise send)`. For each method, take the median ratio across all pairs. "Better" = the method with the lower median, because the MVP's patch worker would ship one fixed method, not pick per pair. The brotli'd-patch column is recorded for information only.
- **Signing:** keep **Ed25519** if the R8-shrunk BouncyCastle code is **under 300 KB** of dex *and* a verify takes under 20 ms on the API 30 emulator. Otherwise our engine uses **P-256 ECDSA** (on every platform, so there's one algorithm to manage). Expo stays on RSA either way: the `expo-updates` client fixes it.

## Non-goals

- iOS patch sizes as a separate study: the bundle is built by the same Hermes from the same JS, so Android numbers stand for both; one iOS spot-check pair is recorded to confirm.
- Changing the POC 2 engine to apply patches. This POC measures; the MVP builds.
- Expo's own patch behaviour (POC 1 covered it). The app chosen happens to be an Expo app, which makes the numbers relevant to both adapters.
- Signing on iOS: CryptoKit has both algorithms built in, so there's no size question.

## Anti-goals

- **Numbers from toy changes.** Every pair is two real published releases of the app, built from its tags.
- **Moving the goalposts.** The thresholds above are fixed before measuring.

## Constraints

- **Disk:** the Mac has about 9 GB free. One clone of the app, reinstalled per tag; delete my old POC build folders (`examples/rn-app/ios/build/dd-*`, Android `build/` outputs) first. Abort a tag rather than fill the disk.
- **Bytecode must match the app's own Hermes:** every bundle is compiled with the `hermesc` that ships in that tag's `node_modules`, not ours.
- Intel x86_64 Mac; Android emulator API 30 (`Api30` AVD) for verify timing.

## Approaches considered

1. **One large open-source app's release history (chosen, the user's call).** Realistic release-to-release change; not the user's own app.
2. **The user's own app.** Most representative, but the user chose the open-source route.
3. **Synthetic edits to the demo app.** Cheap but unrealistic: exactly the anti-goal.

**The app (my call): Bluesky's `social-app`** (github.com/bluesky-social/social-app). Large, actively released (roughly weekly tags `1.130.0`…`1.139.1`), Expo SDK 58 on React Native 0.88, MIT-licensed. Use its 11 most recent tags that build, giving 10 consecutive pairs. If a tag won't install or bundle within 20 minutes, skip it and note it, so the pair spans one extra release (recorded as such). Fallback app if Bluesky fails outright: `mattermost/mattermost-mobile` (`v2.4x.x` tags).

## The how

### Patch measurement (`poc/measure/`)

A committed script, throwaway quality, re-runnable:

1. Shallow-clone the app once into a scratch folder outside the repo; for each tag: check it out, install dependencies with the app's own package manager and lockfile, and produce the **JS bundle** for Android with Expo export with bytecode turned off (plain JS).
2. Compile that JS with the tag's own `hermesc` (`-emit-binary -O`) to `<tag>.hbc`. Also compile it a second time with `-base-bytecode=<previous tag>.hbc` to `<tag>.base.hbc`.
3. For each consecutive pair (A → B), record:
   - full bundle B: raw bytes, gzip -9 bytes, brotli -q 11 bytes
   - plain patch: `bsdiff A.hbc B.hbc` size, also brotli-compressed
   - base-bytecode patch: `bsdiff A.hbc B.base.hbc` size, also brotli-compressed
   - time to make each patch, and time to apply it (`bspatch`), on the Mac
   - assets: count and bytes of assets that changed between A and B (by SHA-256), to show how much of a release isn't the bundle at all
4. Check that `bspatch` output is byte-identical to the target `.hbc` for every patch (a patch that doesn't reproduce its target counts as failed).
5. One iOS spot-check: the latest pair, JS exported for iOS and compiled with the tag's `hermesc` (no native iOS build, no CocoaPods), recording the same columns.

Output: `docs/research/poc/poc-3-patches.csv`, one row per pair (plus the iOS spot-check row).

### Signing measurement

1. **R8 sizes:** build the demo app's release APK with R8 on (`enableProguardInReleaseBuilds = true`, `-dontobfuscate` added for the measurement build so package names stay readable) in two variants:
   - **Ed25519:** the current engine (BouncyCastle for API < 33).
   - **P-256:** BouncyCastle removed, verifier swapped for platform JCA `SHA256withECDSA` on every API level.
   Record `apkanalyzer dex packages --defined-only` bytes for `org.bouncycastle` and for `dev.ota.sdk`, plus `apkanalyzer apk file-size` and `download-size` of each APK.
2. **Verify time:** on the API 30 emulator, a measurement-only entry point verifies one real signed manifest 1,000 times per algorithm (after 100 warm-up runs) and logs the median and p95 per verify.
3. The P-256 verifier is written as a real option in the engine (`P256Verifier` beside the Ed25519 ones), tested against fixed test vectors generated by Node's `crypto` and committed to `sdk/test-vectors/p256.json`, so that if P-256 wins the MVP can adopt it directly. It is not wired in as the default by this POC.
   - **Wire format (my call):** raw, like the Ed25519 path: the signature is 64 bytes `r || s`, the public key is the 65-byte uncompressed point (`04 || x || y`), both base64. That matches CryptoKit's `rawRepresentation`/`x963Representation` on iOS; the Kotlin verifier converts to DER/SPKI for JCA internally. Node generates the vectors with `dsaEncoding: 'ieee-p1363'`.
   - **iOS (my call):** no Swift verifier in this POC (CryptoKit's P-256 is one call, with no size question). `p256.json` is Android-only for now and the vectors README says so; the MVP adds the Swift test if P-256 wins.

Output: `docs/research/poc/poc-3-signing.csv`.

### Write-up

`docs/research/poc/poc-3-measurements.md`: the two decisions, the tables, median and spread per measure, surprises, MVP implications, open questions. The roadmap gets a POC 3 outcome note under the Phase 1 table.

## Left to the builder

- Exact script language (bash or Node TypeScript), file layout under `poc/measure/`, and the measurement entry point's mechanism on Android (intent extra, debug activity or instrumentation), so long as it is off in normal builds.
- How to work around per-tag build quirks of the app (env files, postinstall scripts), recorded as rulings.
