# POC 1 results: can our own server replace EAS Update for a stock Expo app?

Run: 2026-12-23 · Branch `poc-1-expo-update-server` · Design: `docs/superpowers/specs/2026-12-22-poc-1-expo-update-server-design.md` · Raw data: [`poc-1-results.csv`](poc-1-results.csv) · Screenshots: [`poc-1-evidence/`](poc-1-evidence/) · How to repeat: [`poc-1-runbook.md`](poc-1-runbook.md)

## 1. Verdict

**Yes.** A stock, unmodified `expo-updates` client was served entirely by our own small TypeScript server (`poc/expo-server`, about 480 lines of source). All four pass criteria held on Android and iOS, across Expo SDK 58, 57 and 56: **36 of 36 experiments passed.** Code signing and anti-bricking stayed on throughout, and nothing in the client was forked or patched.

| Criterion (from the roadmap) | Result | Evidence |
|---|---|---|
| 1. A stock client installs an update | **PASS** 6/6 | E1 rows in the CSV |
| 2. It applies bsdiff patches | **PASS** 6/6 | E3 rows; patch sizes in §3 |
| 3. It verifies RSA signatures and rejects a tampered one | **PASS** 6/6 | E2 rows: "Code signing verification failed for manifest" (Android), "Code signing incorrect signature" (iOS) |
| 4. It rolls back | **PASS** 12/12 | E4 rows (server rollback command), E5 rows (automatic crash recovery) |
| Bonus: the app works with the server down | **PASS** 6/6 | E6 rows |

## 2. Test matrix

Versions: SDK 58 is `expo` 58.1.5 with `expo-updates` 58.0.25; SDK 57 is 57.0.34 with 57.0.29; SDK 56 is 56.0.24 with 56.0.28. Builds were release builds, on the Android emulator (Android 17, x86_64) and the iPhone 17 Pro simulator (Xcode 26.5).

| SDK · platform | E1 install | E3 patch | E2 tamper | E5 crash | E4 rollback | E6 server down |
|---|---|---|---|---|---|---|
| 58 · Android | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 58 · iOS | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 57 · Android | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 57 · iOS | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 56 · Android | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 56 · iOS | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

## 3. Patch sizes

Each update changed one word of the app (`LABEL = 'v2'` became `'v3'`). The patch was the v2 → v3 Hermes bytecode diff served by our server (status `226`).

| SDK · platform | Full bundle | Patch | Saving |
|---|---|---|---|
| 58 · Android | 1,518,037 B | 322 B | 99.98% |
| 58 · iOS | 1,513,024 B | 320 B | 99.98% |
| 57 · Android | 1,452,569 B | 96,183 B | 93.4% |
| 57 · iOS | 1,447,532 B | 111,910 B | 92.3% |
| 56 · Android | 1,596,697 B | 306 B | 99.98% |
| 56 · iOS | 1,591,661 B | 46,528 B | 97.1% |

**Patch size depends on the content of the change, not on chance.**
- **Same code twice:** exporting identical code twice gives about 250-byte patches, so the export is nearly deterministic.
- **Small edits can still be expensive:** a one-word edit can cost 300 bytes or 20–112 KB, depending on how Hermes lays out its string table. For example, in a separate re-export on SDK 58, v2 → v3 cost 302 B but v3 → v4 cost 66–91 KB. The experiments' own update-to-update patches are all listed in [`poc-1-server-downloads.csv`](poc-1-server-downloads.csv).
- **Worst case seen:** 7.7% of the full bundle.
- **The known fix:** this matches why Zepto Delta compiles each update with Hermes `-base-bytecode` (research report §5). We can't change how Expo compiles, so for Expo, patch sizes will vary in this way.

## 4. Undocumented Expo behaviour we depend on

The bsdiff patch extension isn't in the published protocol spec (https://docs.expo.dev/technical-specs/expo-updates-1/). We implemented it from the client source, and it's present in all three SDKs tested.

| Behaviour | Android source (`android/src/main/java/expo/modules/updates/loader/FileDownloader.kt`) | iOS source (`ios/EXUpdates/AppLoader/FileDownloader.swift`) |
|---|---|---|
| Request header `A-IM: bsdiff`, launch asset only | 58: L57, L907 · 57: L55, L881 · 56: L55, L843 | 58: L87 · 57/56: L73 (constant definition; where it's sent not cited) |
| Response accepted if status `226` **or** header `im: bsdiff` | 58: L263, L281 · 57/56: L261, L279 | 58: L525, L544 · 57/56: L509, L528 |
| Response must carry `expo-base-update-id` equal to the running update | 58: L59 · 57/56: L57 | 58: L89 · 57/56: L75 |
| On by default (`enableBsdiffPatchSupport`) | `UpdatesConfiguration.kt` (`?: true`) | `UpdatesConfig.swift` 58: L316 · 57/56: L293 (`?? true`) |

**Also relied on, and observed rather than documented:**
- **Patch requests from the built-in bundle:** the client sends `A-IM: bsdiff` with `Expo-Current-Update-Id` set to the *embedded* update's id, even on the first update after install. Our server doesn't know that id, so it answers with the full bundle. Across all 6 SDK and platform runs, the server log (extracted to [`poc-1-server-downloads.csv`](poc-1-server-downloads.csv)) shows **12 of 12** downloads that started from the built-in bundle were full (E1, plus E6 after the E4 rollback), and **12 of 12** update-to-update downloads were patches. Every full download had asked for a patch.
- **Crash recovery differs by platform** (E5):
  - **Android** recovered *inside the same launch* ("ErrorRecovery: exception encountered … falling back to older update"). The user never saw the app close.
  - **iOS** logged "ErrorRecovery fatal exception", then "markFailedLaunchForUpdate". The app closed once and came back on the last good update.

## 5. What surprised us

1. **Patch sizes vary a lot between edits** (§3). Plan for about half of patches being tiny (hundreds of bytes) and half being 3–8% of the bundle: of the 12 measured, 4 were under 400 B and 8 were 46–124 KB.
2. **iOS crash recovery costs the user one app close; Android's doesn't** (§4).
3. **iOS logs less by default:** it doesn't log a success line for signature verification. E1 on iOS is evidenced by the screen and the server log instead.
4. **SDK 56 was fine despite Expo's warning:** expo-doctor flags a known Hermes regression in SDK 56 (one failed check), but every SDK 56 experiment passed.
5. **Tooling hazards when testing:**
   - `expo run:ios` leaves an "Open in…" system pop-up over the app, which partly covered two SDK 57 iOS screenshots.
   - Android's `uiautomator` clashes with other accessibility clients and can wedge `adb`.
   - Neither affects users.

## 6. What this means for the Phase 2 MVP

- **Expo support goes ahead as planned.** It's a server-side integration: no client SDK to maintain, and customers keep stock `expo-updates`.
- **Minimum supported Expo SDK: 56,** the oldest we tested. We'd claim nothing older until it's tested.
- **Upload the built-in bundle at build time.** Our CLI should upload each store build's embedded bundle with its embedded update id, so the *first* update after install can be a patch. Without it, every new install's first update is a full ~1.5 MB download.
- **Expo signing must be RSA.** Expo's client verifies `rsa-v1_5-sha256` signatures against a certificate built into the app. Our planned Ed25519 signing applies to our own React Native engine only.
- **Patches multiply storage.** There's one patch per (target, base, platform). Generate them on demand and cache them, as the POC does, or pre-build them only for bases that still have meaningful traffic.
- **The CDN must not cache patches by URL alone.** A patch and a full bundle share one URL, distinguished only by the `A-IM` and `Expo-Current-Update-Id` request headers. The CDN must either vary its cache on those headers or bypass the cache for patch requests. A naive CDN would serve the wrong bytes, though the client's hash check would reject them and fall back.
- **Signed directives work,** including `rollBackToEmbedded`. The dashboard's "roll back" button can map straight onto them.

## 7. Open questions

1. **Real phones:** behaviour on real devices over mobile networks: download interruption, slow links, background termination. This needs the VM over HTTPS.
2. **Certificate rotation:** the certificate is compiled into the app. Rotating it may need a new store build, unless `codeSigningIncludeManifestResponseCertificateChain` (seen in `UpdatesConfiguration.kt`) supports a chain. Investigate before the MVP.
3. **Behaviour under change:** we haven't yet tested a CDN in front of the server (cache keys, `Vary`), HTTPS, or a runtime-version mismatch between builds.
4. **SDK coverage:** SDKs older than 56, and SDK 59 (published as a template on 2026-12-23, not tested).
5. **Asset diffing:** images and fonts are always sent in full. Expo only patches the launch asset.
6. **Smaller Expo patches:** could they be made smaller without controlling Hermes compilation, for example by trying several bases and serving the smallest?
