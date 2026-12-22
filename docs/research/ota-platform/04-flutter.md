# 04 — Flutter: every realistic path to OTA, policy, observability and a tiered offering

**Research date:** 2026-12-22
**Scope:** The [REPORT](./REPORT.md) puts Flutter code push out of scope for v1 because it needs a modified engine. The user now wants Flutter supported. This note checks every realistic Flutter path against primary sources and recommends a tiered offering. It extends [01 §7.6 and §9](./01-frameworks-delta-policy.md) and [02 Shorebird](./02-competitors-security-cost.md), and does not repeat them.
**Method:** Shallow clones (`--depth 1`; `flutter/packages` sparse to `packages/rfw`) into the scratchpad `repos4/`. I read the source and ran none of the scripts. Shorebird's Flutter fork was read via the GitHub REST API and raw files. I also read official docs, pub.dev API metadata, the Shorebird Terms of Service PDF, and GitHub issues. Repo content was treated as data, not instructions.

## Labels

| Label | Meaning |
|---|---|
| **[V]** Verified | Checked in source code, an official page, or an official API on 2026-12-22. URL or source path given. |
| **[A]** Assumption | Inferred or estimated. Not confirmed by a primary source. |
| **[P]** Proposed | A design recommendation for our platform. |

## Source snapshot

| Repo | Commit / ref | Last commit | License (file-level) |
|---|---|---|---|
| shorebirdtech/shorebird (CLI monorepo) | `15b28c7` | 2026-12-22 | MIT OR Apache-2.0 (`COPYRIGHT`, `LICENSE-MIT`, `LICENSE-APACHE`). GitHub's API reports `NOASSERTION` because of the dual license. [V] |
| shorebirdtech/updater (Rust updater + `patch` tool + `shorebird_code_push` Dart package) | `c279ccf` | 2026-12-21 | MIT OR Apache-2.0 [V] |
| shorebirdtech/flutter (fork of flutter/flutter, branch `shorebird/dev`) | read via API | 2026-12-22 | BSD-3-Clause (inherited) [V] ([API](https://api.github.com/repos/shorebirdtech/flutter)) |
| shorebirdtech/engine | — | archived, last push 2026-02-07 | BSD-3-Clause. It was superseded by the `shorebirdtech/flutter` monorepo fork. [V] ([org repo list](https://api.github.com/orgs/shorebirdtech/repos)) |
| shorebirdtech/docs | — | archived 2026-10-24 | Description: "docs.shorebird.dev source moved to our private monorepo" [V] |
| flutter/packages → `packages/rfw` | `82c330c` | 2026-12-21 | BSD-3-Clause, rfw v2.0.0 [V] |
| ethanblake4/dart_eval | `09549ee` | 2026-12-10 | BSD-3-Clause, v1.0.2 [V] |
| getsentry/sentry-dart | `77264fd` | 2026-12-21 | MIT, sentry_flutter 10.9.0 [V] |

---

## 1. Executive summary

1. **[V] Flutter has no first-party code push, and the Flutter team says so.** The tracking issue [flutter/flutter#14330](https://github.com/flutter/flutter/issues/14330) is pinned "_not on Flutter's roadmap_" and points to Shorebird as the third-party product. In 2019 the team wrote that "any solution would be limited to JIT code on Android and interpreted code on iOS" ([comment](https://github.com/flutter/flutter/issues/14330#issuecomment-485565194)). In 2022 it recommended UI-push solutions "like package:rfw" ([comment](https://github.com/flutter/flutter/issues/14330#issuecomment-1279484739)).
2. **[V] Shorebird's code push depends on closed parts.** The engine fork (`shorebirdtech/flutter`, BSD-3) and the Rust updater (MIT/Apache) are public. The fork's `DEPS` pulls its Dart SDK from `git@github.com:shorebirdtech/dart-sdk.git`, which is not publicly reachable (HTTP 404). The patch linker ships as a downloaded `aot-tools.dill` with no public source. Shorebird's founder said in 2023 that "our custom Dart interpreter and server source code are not" open ([#485](https://github.com/shorebirdtech/shorebird/issues/485)). **So a third party cannot rebuild iOS code push from the open repos.**
3. **[V] Self-hosting Shorebird is excluded by policy and by contract.** The FAQ says "No, on any plan, Enterprise included" and "Using the Shorebird CLI or engine with your own patch backend isn't supported" ([FAQ](https://docs.shorebird.dev/code-push/faq/)). A community self-hosting PR was declined with "We have no plans to support self-hosting at this time" ([#3469](https://github.com/shorebirdtech/shorebird/pull/3469)). The ToS licenses the Services only "solely during the applicable term of Your use of the Services" ([ToS PDF](https://shorebird.dev/legal/Terms%20of%20Service%20-%20Shorebird%20Code%20Push.pdf), §E).
4. **[V] On Android, a Shorebird patch is a replacement `libapp.so` (AOT machine code) that the engine opens with `fml::NativeLibrary`.** On iOS, changed code runs in Shorebird's interpreter (fork `engine/src/flutter/shell/common/shorebird/shorebird.cc`). **[A]** The Android mechanism sits uneasily with our own product rule "Never ship a native-code OTA path" ([01 §9.2](./01-frameworks-delta-policy.md#92-permitted--restricted--prohibited-matrix)). It also differs from the Flutter team's 2019 "JIT on Android" reading. So **forking the engine ourselves is not recommended** even for Android.
5. **[V] The paths that need no fork are real but limited.** They are Remote Flutter Widgets (`rfw`, published by flutter.dev, v2.0.0, "relatively stable"), content/config/asset delivery, and WebView content. Deferred components are not OTA: "Flutter doesn't support dispatching partial updates without re-uploading new Android App Bundles" ([docs](https://docs.flutter.dev/perf/deferred-components)).
6. **[V] A pure-Dart interpreter exists.** `dart_eval`/`flutter_eval` (BSD-3, single maintainer) offers interpreted code push at pre-declared `HotSwap` points. Its performance is "roughly comparable to Python" ([README](https://github.com/ethanblake4/dart_eval)). **[P]** Offer it only as an opt-in "Labs" capability.
7. **[P] Recommendation.**
   - **Tier 1 (V1):** a Flutter adapter for signed content, config and RFW-based server-driven UI, plus a Flutter observability SDK.
   - **Tier 1.5 (Labs, after a POC):** `flutter_eval` bytecode at declared hot-swap points.
   - **Tier 2 (code push):** integrate with Shorebird as the code-push engine. Correlate its patches with our release health, and pursue a partnership/reseller agreement. Do **not** fork the engine.
8. **[V] Flutter observability is well supported.** It has `FlutterError.onError` and `PlatformDispatcher.instance.onError` hooks ([docs](https://docs.flutter.dev/testing/errors)), `--split-debug-info` symbol files ([docs](https://docs.flutter.dev/deployment/obfuscate)), and Sentry's server-side `build_id` + `isolate_dso_base` symbolication (sentry-dart source). Shorebird patches change the AOT image, so **symbols must be uploaded per patch** (Shorebird [#3500](https://github.com/shorebirdtech/shorebird/issues/3500); `sbsymbols.dart`).

---

## 2. Path inventory

| # | Path | Changes Dart logic? | Engine fork? | Who maintains it | Self-hostable by us? | Verdict |
|---|---|---|---|---|---|---|
| A | **Shorebird (hosted)** | Yes, any Dart code and `pubspec.yaml` assets [V](https://docs.shorebird.dev/code-push/faq/) | Shorebird's | Shorebird (Code Town Inc.) | No [V] | **Integrate / partner** [P] |
| B | **Our own engine fork** (rebase Shorebird's public fork, or build from scratch) | Android: AOT swap is technically possible from public code [V src]. iOS: needs an interpreter that isn't public [V] | Ours | Us | Yes | **Reject** [P] (§3.4) |
| C | **Remote Flutter Widgets (`rfw`)** | No. Declarative widget trees plus data; events go to compiled handlers [V](https://github.com/flutter/packages/tree/main/packages/rfw) | No | Flutter team (publisher flutter.dev) [V](https://pub.dev/packages/rfw) | Yes | **Tier 1** [P] |
| D | **Content / config / assets** (JSON, images, fonts via `FontLoader`, Lottie, ML models as data) | No | No | Us | Yes | **Tier 1** [P] |
| E | **WebView content** (`webview_flutter`, publisher flutter.dev) | JS in a WebView only | No | Flutter team [V](https://pub.dev/packages/webview_flutter) | Yes | **Tier 1 (optional)**, reusing the Capacitor-style web-asset adapter [P] |
| F | **Deferred components** | Loads Dart AOT code shipped in the AAB; no OTA | No | Flutter team | n/a (Play delivers) | **Not an OTA path** [V](https://docs.flutter.dev/perf/deferred-components) |
| G | **`dart_eval` / `flutter_eval`** bytecode (`.evc`) | Yes, at declared `HotSwap` points; needs bindings | No | One maintainer (publisher ethanblake.xyz) [V](https://pub.dev/packages/flutter_eval) | Yes | **Tier 1.5 Labs, POC-gated** [P] |
| H | **Flutter web in a WebView** | Yes (whole web build) | No | Us | Yes | **Reject.** Poor UX/perf; Shorebird's own notes rate perf "Poor (untested)" (`shorebird/NOTES_ON_CODEPUSH.md`) [V/A] |
| I | **Wasm logic (`wasm_run_flutter`) + RFW events** | Yes, Wasm modules | No | Community; no verified publisher [V](https://pub.dev/packages/wasm_run_flutter) | Yes | **Watch only** [A] |

---

## 3. Shorebird in depth

### 3.1 How code push works technically

**Build side**
- **[V]** `shorebird release` builds with Shorebird's fork of Flutter, "which adds the updater to the Flutter engine" ([FAQ](https://docs.shorebird.dev/code-push/faq/)). The fork's `DEPS` pins the updater (`updater_rev: c279ccf…`) and the private Dart SDK (`dart_sdk_git: git@github.com:shorebirdtech/dart-sdk.git`, `dart_sdk_revision: fd202ea…`). Prebuilt Dart SDKs are served from the GCS bucket `shorebird-dart-sdk-prebuilt` ([DEPS](https://raw.githubusercontent.com/shorebirdtech/flutter/shorebird/dev/DEPS)).
- **[V] Android patch.** The CLI pulls each `libapp.so` out of the built AAB (`shorebird_cli/lib/src/commands/patch/android_patcher.dart`). It then diffs it against the release with the `patch` tool: a bidiff-derived diff compressed with zstd (`updater/patch/README.md`). Android patches "are not linked" ([performance doc](https://docs.shorebird.dev/code-push/performance/)).
- **[V] iOS patch.**
  - `aot_tools link --base=<release App.framework/App> --patch=<new out.aot> --analyze-snapshot=…` produces `out.vmcode` and a **link percentage** (`apple_patcher_mixin.dart`, `executables/aot_tools.dart`).
  - When the toolchain supports it, a stable "patch diff base" is generated from the release snapshot's Dart regions. `out.vmcode` is then diffed against it.
  - The CLI computes SHA-256 over the *inflated* patch and calls `signHash(hash)` (`apple_patcher_mixin.dart`).
- **[V] Linker semantics.** "Code the linker can match to the release keeps running on the CPU." Changed code, and code that depends on it, runs in the interpreter. Below 90 % triggers a warning. Since 1.6.135, patches below 20 % are refused by default ([performance doc](https://docs.shorebird.dev/code-push/performance/); `Patcher.linkPercentageWarningThreshold = 90`).
- **[V] Closed tooling.** `aot-tools.dill` is downloaded from `${shorebirdToolsBaseUrl}` with `checksum => null` (`shorebird_cli/lib/src/cache.dart`). The repos `shorebirdtech/aot_tools`, `aot-tools` and `dart-sdk` all return 404 on the public API. **[A]** The linker and interpreter live in the private Dart SDK fork and private tooling. This matches the founder's 2023 statement that the interpreter and server are not open ([#485 comment](https://github.com/shorebirdtech/shorebird/issues/485)).

**Device side (engine + Rust updater)**
- **[V] Loading.** In `shell/common/shorebird/shorebird.cc` (fork):
  - With `SHOREBIRD_USE_INTERPRETER` (iOS/macOS), the patch path is *front-inserted* into `settings.application_library_paths`, so "everything it linked against still executes out of the base image".
  - Otherwise (Android, desktop), "The patch replaces the release's library outright". `application_library_paths` is cleared and the patch path is added, after `PatchHasSnapshots()` succeeds via `fml::NativeLibrary::Create(patch_path)`.
- **[V]** "On iOS, a patch's changed code runs in Shorebird's interpreter, which is built for physical arm64 iOS devices", so patches don't install on the iOS Simulator ([FAQ](https://docs.shorebird.dev/code-push/faq/)).
- **[V] Updater.**
  - It is Rust with a C API, built as `libupdater.a` and linked into `libflutter.so`. Its principle is "first, do no harm… fail open" (`updater/library/README.md`).
  - Boot state machine: `last_boot_patch`, `last_attempted_patch` and `next_boot_patch` in `patches_state.json`. `record_launch_failure` falls back to the last good patch or the base release.
- **[V] Protocol.**
  - `POST {base_url}/api/v1/patches/check` with `app_id, channel, release_version, platform, arch, client_id (random per install), current_patch_number`. The response has `patch_available`, `patch`, and `rolled_back_patch_numbers`.
  - Other endpoints: `POST /api/v1/patches/events` and `POST /api/v1/patches/crashes` (identifier-free crash frames).
  - HTTPS is required unless the `allow-http` feature is built in (`updater/library/src/network.rs`).
- **[V] Signing.**
  - The updater checks the offer's signature over the server-provided hash *before downloading*. It then inflates and checks SHA-256.
  - Modes: `install_only` (default) or `strict` (re-verify at every boot; ~29 ms for a 42.5 MB patch on iPhone 14 Pro). The public key is `patch_public_key` in `shorebird.yaml` (`updater/docs/trust_model.md`, `library/src/yaml.rs`).
  - The algorithm is RSASSA-PKCS1-v1_5 SHA-256 ([02](./02-competitors-security-cost.md)).
- **[V] Not patchable:** native code, native resources, new font families, and Flutter version changes. Assets are patchable on Flutter ≥ 3.50.2 (≤ 100 MB) ([FAQ](https://docs.shorebird.dev/code-push/faq/)).

### 3.2 What is open, and under which license

| Component | Where | Open? | License | Notes |
|---|---|---|---|---|
| CLI (`shorebird_cli`), code-push client and protocol packages | shorebirdtech/shorebird | Yes [V] | MIT OR Apache-2.0 [V] | Talks to `api.shorebird.dev`. Docs say a `base_url` proxy must forward "every request to `https://api.shorebird.dev`" [V](https://docs.shorebird.dev/system/firewalls-and-mirrors/) |
| Updater (Rust), `patch` packager, `shorebird_code_push` Dart API | shorebirdtech/updater | Yes [V] | MIT OR Apache-2.0 [V] | `base_url` configurable (`config.rs` default `https://api.shorebird.dev`) |
| Flutter framework + engine changes | shorebirdtech/flutter (`shorebird/dev`) | Yes [V] | BSD-3-Clause [V] | 324 commits ahead of tag 3.50.4, ~16.3k added lines across ≥281 files: `flutter_tools`, `engine/src/flutter/shell`, `runtime` and CI workflows [V] ([compare API](https://api.github.com/repos/flutter/flutter/compare/3.50.4...shorebirdtech:flutter:shorebird/dev)) |
| Dart SDK fork (VM changes; **[A]** interpreter + linker support) | `shorebirdtech/dart-sdk` | **No**: SSH-only in DEPS, 404 publicly [V] | n/a | Without it, iOS patches can't be built or run |
| `aot_tools` (linker) | downloaded `aot-tools.dill` | **No public source** [V] | n/a | Needed for iOS/macOS patches |
| Backend (api, console, CDN) | — | **No** [V] ([#485](https://github.com/shorebirdtech/shorebird/issues/485)) | n/a | "Oh, we don't have any secret sauce in our infra" (founder, 2024-07-08, same issue) |
| Docs | moved to private monorepo [V] | No (the site is public) | — | — |

**[V]** The handbook says "we default all our source code to being open". It lists exceptions for "Security features" and "Experimental features" ([handbook](https://handbook.shorebird.dev/departments/engineering/)).

### 3.3 Self-hosting or a custom server: supported or forbidden?

- **[V] Not supported, by explicit policy.**
  - FAQ: "No, on any plan, Enterprise included." "Code Push is a hosted service only, and Shorebird has no plans to offer on-premises or self-hosted versions." "Using the Shorebird CLI or engine with your own patch backend isn't supported." ([FAQ](https://docs.shorebird.dev/code-push/faq/))
- **[V] Issue history.**
  - [#485](https://github.com/shorebirdtech/shorebird/issues/485) "on-prem, cloud-prem or self-hosting" (2023) drew many requests: fintech, GDPR/data transfer, China reachability.
  - In 2024 the founder floated a bring-your-own-S3 "cloud prem". He then wrote that "we do not have any plans to add such in the near future", citing "Affording the complexity" and a focus on "issues which apply to thousands of customers".
  - [#3469](https://github.com/shorebirdtech/shorebird/pull/3469) "feat/self hosting" (community PR) was closed 2026-01-17.
  - [#4552](https://github.com/shorebirdtech/shorebird/issues/4552) (open, 2026-11-28) asks for a `cdn_base_url`, because `base_url` "only covers the API" and patches download from the absolute `download_url` on `cdn.shorebird.cloud`.
- **[V] Contract.**
  - The ToS (effective 2025-08-15) grants a "limited, personal, non-exclusive, non-transferable, non-sub-licensable license" to use the Services "solely during the applicable term", and to distribute apps built with them "but without including or distributing the Services or any part thereof" (§E).
  - §I says you "agree not to sell, license, rent, modify, distribute… or create derivative works from any materials or content accessible on the Service".
  - ([ToS PDF](https://shorebird.dev/legal/Terms%20of%20Service%20-%20Shorebird%20Code%20Push.pdf))
- **[A] Practical reading.** The public `base_url` setting and the simple JSON protocol make a compatible server technically trivial *for apps built with Shorebird's engine*. But those engines and the iOS linker come from Shorebird under the ToS. Pointing them at a non-Shorebird backend is unsupported and likely outside the license. A Chinese site claiming Shorebird self-hosting (flutterpatch.cn, mentioned in #485) is unverified. **We must not build on that.**

### 3.4 Could a third party legally fork or rebase the engine? What would it cost?

**Legal [V facts, A interpretation]**
- The public fork is BSD-3 and the updater is MIT/Apache. Forking and rebasing *those* is legally permitted with attribution.
- The private Dart SDK fork and `aot_tools` are not licensed to us. The ToS forbids derivative works of Service materials.
- A clean-room fork could therefore ship **Android AOT replacement** (public code). For **iOS** we would have to write our own Dart interpreter and linker from scratch.

**Technical and policy obstacles [V/A]**
1. **iOS.** **[A]** There is no public Dart interpreter at VM level. `dart_eval` is a source-level interpreter written in Dart, not a VM bytecode interpreter that can mix with AOT code, so it is not a substitute. Shorebird built theirs over ~3 years. iOS support was "entirely focused" work through 2023 ([#485](https://github.com/shorebirdtech/shorebird/issues/485) comments).
2. **Android policy.** **[V]** The patch is ELF machine code loaded by the engine (§3.1). **[A]** Google Play's text forbids downloading "executable code (such as dex, JAR, .so files)" except "code that runs in a virtual machine or an interpreter". Shorebird asserts compliance by pointing to that exception ([FAQ](https://docs.shorebird.dev/code-push/faq/)). The Flutter team's 2019 reading allowed only JIT on Android. **[P]** Our rule 1 in [01 §9.2](./01-frameworks-delta-policy.md#92-permitted--restricted--prohibited-matrix) ("Never ship a native-code OTA path") and our "no `native-lib` artifact role" design exclude this for us.
3. **Maintenance cadence.** **[V]** In 2026 Flutter shipped **4 stable minor releases** (3.41.0 on 02-11, 3.44.0 on 05-18, 3.47.0 on 08-12, 3.50.0 on 11-11). It also shipped **36 more stable hotfix releases** (40 stable versions in 2026 in total) ([releases_macos.json](https://storage.googleapis.com/flutter_infra_release/releases/releases_macos.json)). Upstream policy: "every third `beta` is promoted to `stable`" ([release channels](https://github.com/flutter/flutter/blob/master/docs/releases/Flutter-build-release-channels.md)). Shorebird commits to minors "within 5 business days" and patches "within 1 business day" ([FAQ](https://docs.shorebird.dev/code-push/faq/)). Its fork carries per-version `flutter_release_ex/<ver>-rcN` branches (often 5–10 RCs per version) [V branches API].
4. **[A] Cost estimate (Proposed for planning only).**
   - **Android-only fork:** 2–3 engineers ongoing for rebases, engine CI for every Android ABI, artifact hosting, and a `flutter_tools` wrapper. Plus a toolchain-distribution business, because customers must build with *our* Flutter.
   - **iOS interpreter:** a specialised VM team (≥4–6 engineers [A]) over multiple years.
   - It competes head-on with a funded incumbent that has 400k monthly downloads of `shorebird_code_push` ([pub.dev score API](https://pub.dev/api/packages/shorebird_code_push/score), downloadCount30Days = 400,804; CI inflates this).
   - **[P] Verdict: reject.**

### 3.5 Partner, integrate or resell instead

- **[V] Integration hooks that exist today:**
  - The device-side Dart API `ShorebirdUpdater.readCurrentPatch()` / `readNextPatch()` / `checkForUpdate()` / `update()` (`updater/shorebird_code_push/lib/src/shorebird_updater_io.dart`, MIT).
  - An authenticated CLI passthrough `shorebird api <endpoint>`, "Modeled on `gh api`" (`commands/api_command.dart`), plus CI integrations (GitHub Actions, Codemagic built-in [V](https://docs.codemagic.io/flutter-distributing/shorebird/)).
- **[V]** There is no public partner or reseller program. A web search found only the Codemagic product integration ([Shorebird blog](https://shorebird.dev/blog/shorebird-codemagic)).
- **[P] Three levels:**
  1. **"Bring your own Shorebird" (no agreement needed).** Our CLI wraps `shorebird release` / `shorebird patch` as a pass-through. Our Flutter SDK reads the current patch number and tags every telemetry event with `ota.provider=shorebird, ota.patch=<n>`. Our dashboard shows Shorebird patches beside native builds and computes **crash-free rate per patch**. **[A]** Rollback actions would call Shorebird's API with the customer's token. The exact endpoints need confirming (the `shorebird patches` command group exists in the CLI source; the HTTP API is not publicly documented).
  2. **Technology partnership.** A co-marketed integration, webhooks from Shorebird on patch publish, and Shorebird consuming our release-health signal for auto-rollback.
  3. **Reseller / OEM.** We bill Flutter code push inside our plan and Shorebird remains the processor. This needs a commercial contract: the ToS licenses are "non-transferable, non-sub-licensable".

---

## 4. Official Flutter options with no engine fork

### 4.1 Remote Flutter Widgets (`package:rfw`)
- **[V] Ownership and status.**
  - Publisher flutter.dev; v2.0.0 published 2026-10-21; 699 likes and 46.5k downloads/30 days ([pub.dev API](https://pub.dev/api/packages/rfw)).
  - Source: `flutter/packages/packages/rfw`. Requires `flutter: ">=3.44.0"` and depends on `material_ui` (`pubspec.yaml`).
  - Status: "This package is relatively stable." Format compatibility is best-effort: "submit tests… as a golden test" (README).
- **[V] Model.**
  - *Remote widget libraries* (`.rfw` binary, `.rfwtxt` text) plus *configuration data* (`DynamicContent`) are rendered by `RemoteWidget` + `Runtime`.
  - They bottom out in *local widget libraries* compiled into the app (core widgets, some Material, and app-defined ones).
  - Events call back into compiled code.
  - Format parsers have "no dependency on Flutter's `dart:ui`", so our server and CLI can validate and encode them. Binary signatures: library `FE 52 46 57`, data `FE 52 57 44` (`lib/src/dart/binary.dart`).
- **[V] Limits (README).** "Once you realize that you can ship UI… you will slowly be tempted to move your whole application to this model. This won't work." There are no page transitions, drag-and-drop or custom painters. "Adding new features… are all changes that are best made in Flutter itself."
- **[P] Fit.** This is the `sdui` update kind from the [REPORT adapter contract](./REPORT.md#102-build-side-contract-typescript-p). Compatibility = the **local widget catalog hash** compiled into the binary (§8.3).

### 4.2 Deferred components
- **[V]** Android (and web) only. "You must build the entire app and upload that app as a single Android App Bundle (AAB)." Modules arrive via Play Feature Delivery: "the needed Android module containing the Dart AOT library and assets is downloaded by the Flutter engine using the Play store's delivery feature." "Flutter doesn't support dispatching partial updates without re-uploading new Android App Bundles for the entire application." (Page updated 2026-11-20, Flutter 3.50; [docs](https://docs.flutter.dev/perf/deferred-components).)
- **[P]** Not an OTA mechanism. Show it only in the capability matrix as "store-delivered modularisation".

### 4.3 Asset, config and content delivery
- **[V]** `pubspec.yaml` assets are bundled at build time. Runtime-downloaded content needs runtime loaders. Example: `FontLoader` "enables the dynamic loading of fonts at runtime" from `ByteData` ([API](https://api.flutter.dev/flutter/services/FontLoader-class.html)). Images load from files via standard widgets **[A]**.
- **[P]** Reuse the universal `content` / `config` artifact roles. The Flutter SDK exposes a verified local directory and a typed config map. No native pre-boot hook is needed, because content is read after the Dart isolate starts.

### 4.4 WebView / web content
- **[V]** `webview_flutter` 4.14.1, publisher flutter.dev ([pub.dev](https://pub.dev/packages/webview_flutter)).
- **[P]** Offer the same signed web-asset bundle as the Capacitor adapter, loaded from a verified local directory. Apple Guideline 4.7 applies if it's presented as mini apps ([01 §9.1](./01-frameworks-delta-policy.md#91-quoted-primary-texts-v)).

---

## 5. Dart interpreters and eval

| Project | What it is | Maturity signals | Performance | Notes |
|---|---|---|---|---|
| **dart_eval** 1.0.2 | "extensible bytecode compiler and interpreter for the Dart language, written in Dart". Uses the analyzer, then typed register bytecode (`.evc`) [V](https://github.com/ethanblake4/dart_eval) | Reached 1.0. Claims "100% pass rate on the Dart 3+ SDK runtime language tests (excluding tests requiring VM flags)". 281 likes, 8.1k downloads/30 d. One maintainer (publisher ethanblake.xyz) [V](https://pub.dev/api/packages/dart_eval/score) | "roughly comparable to Python"; benchmarks in `benchmark/` [V] | Sandboxed permissions (`NetworkPermission`, `FilesystemPermission`, `runtime.grant`) [V]. Partial support for isolates and deferred imports [V] |
| **flutter_eval** 1.0.1 | Flutter bridge: `HotSwapLoader(uri: …evc)` + `HotSwap(id: …)` widgets; strategies `immediate`, `cache`, `cacheApplyOnRestart` [V](https://github.com/ethanblake4/flutter_eval) | 275 likes, 2.5k downloads/30 d [V] | Interpreted widget code. Bridged Flutter classes run at native speed [V README] | "does not support all of them. Existing code may need modification." It covers a listed subset of widgets [V] |
| hetu_script 0.8.0 | A separate scripting language for Dart apps | 55 likes, 535 downloads/30 d [V](https://pub.dev/api/packages/hetu_script/score) | — | Not Dart, so it doesn't reuse app code. Not recommended [P] |
| wasm_run_flutter 0.2.0+1 | Wasm runtime bindings; RFW README suggests it for event logic | No verified publisher [V](https://pub.dev/packages/wasm_run_flutter) | — | Watch only [A] |

**Policy angle [V quote, A interpretation].** dart_eval's own FAQ says: "Though Apple's official guidelines are unclear, many popular apps use similar techniques… Apple is likely to remove apps if they introduce policy violations in updates." Interpreted bytecode falls under the same DPLA 3.3.1(B) "interpreted code" allowance and Play interpreter exception as RN bundles, with the same Guideline 2.5.2 review risk.

**[P]** For us, `flutter_eval` is the **only fork-free path that updates Dart logic**. It is bounded by pre-declared hot-swap points, a bindings surface fixed at build time, interpreter speed, and bus-factor 1. Treat it as Labs until the POC (§9, POC-F3) passes.

---

## 6. Policy

The primary texts (Apple Guideline 2.5.2, 2.5.19, 4.7, DPLA 3.3.1(B); Google Play Device and Network Abuse) are quoted in [01 §9.1](./01-frameworks-delta-policy.md#91-quoted-primary-texts-v) and are not repeated here. Flutter-specific additions:

- **[V] Flutter team (2019):** "To comply with our understanding of store policies on Android and iOS, any solution would be limited to JIT code on Android and interpreted code on iOS." ([comment](https://github.com/flutter/flutter/issues/14330#issuecomment-485565194))
- **[V] Flutter team (2022):** "the situation with the stores has only gotten stricter. Even the JavaScript-based solutions aren't really welcome by the stores at this point." ([comment](https://github.com/flutter/flutter/issues/14330#issuecomment-1279484739))
- **[V] Shorebird:** "The iOS App Store requires all app update systems (like Shorebird's) to use an interpreter." ([performance doc](https://docs.shorebird.dev/code-push/performance/)) "As long as your updates don't change the app's purpose, updating with Shorebird complies with Apple's guidelines." "Deliberately using Shorebird to break store guidelines violates Shorebird's Terms of Service and can end your account." ([FAQ](https://docs.shorebird.dev/code-push/faq/))

### 6.1 Policy matrix (Flutter paths)

| Path | Apple App Store | Google Play | Our product rules ([01 §9.2](./01-frameworks-delta-policy.md#92-permitted--restricted--prohibited-matrix)) |
|---|---|---|---|
| C. RFW server-driven UI | **Permitted** [A]: data rendered by compiled widgets. 2.3.1 disclosure and 2.5.19 still apply | **Permitted** [A] | Allowed (`sdui`) [P] |
| D. Content / config / assets | **Permitted** [A]. Flags must gate reviewed features (2.5.19) [V quote] | **Permitted** [A] | Allowed [P] |
| E. WebView web content | **Restricted.** Interpreted JS under 3.3.1(B); 4.7 obligations if mini apps [V quote/A] | **Restricted.** Exempt as "JavaScript in a webview", must not enable policy violations [V quote] | Allowed (`web-assets`) [P] |
| F. Deferred components | n/a (not on iOS) [V] | **Permitted**: Play's own delivery mechanism [V] | Not offered as OTA [P] |
| G. flutter_eval bytecode | **Restricted.** Interpreted code; 2.5.2 wording risk [A] | **Restricted.** Interpreter exception [V quote/A] | Labs only, signed, purpose-preserving [P] |
| A-iOS. Shorebird (interpreter) | **Restricted.** Interpreter; Shorebird claims compliance [V claim, A] | — | Integrate, don't operate [P] |
| A-Android. Shorebird (replacement AOT `libapp.so`) | — | **Restricted / gray.** Patch is ELF machine code loaded by the engine [V src]. Shorebird relies on the VM/interpreter exception [V]. The Flutter team's 2019 reading was "JIT" only [V] | We don't deliver this ourselves. Rule 1 forbids a native-code path; there is no `native-lib` role [P] |
| B. Our own fork (Android AOT) | — | Same as A-Android, with us as the operator [A] | **Prohibited** by rule 1 [P] |
| H. Flutter-web-in-WebView | Restricted (as E) | Restricted (as E) | Not offered (quality) [P] |

**[P] Consequence.** In Tier 2 we orchestrate and observe Shorebird but never host or deliver its Android binary patches. Policy liability stays with the provider and the developer (Shorebird ToS). That needs legal review (Q3).

---

## 7. Observability for Flutter

- **[V] Error hooks.**
  - "All errors caught by Flutter are routed to the FlutterError.onError handler."
  - "When errors occur without a Flutter callback on the call stack, they are handled by the `PlatformDispatcher`'s error callback." Returning `true` marks it handled.
  - `ErrorWidget.builder` replaces failed builds.
  - (Page updated 2026-09-29; [docs](https://docs.flutter.dev/testing/errors).)
  - Sentry implements these in `packages/flutter/lib/src/exception/flutter_error_integration.dart` and `on_error_integration.dart`, plus a guarded zone (`packages/dart/lib/src/zone/`) [V src].
- **[V] Symbols.**
  - `flutter build <target> --obfuscate --split-debug-info=<dir>` writes per-architecture SYMBOLS files such as `app.android-arm64.symbols`, symbolicated with `flutter symbolize -i <trace> -d <symbols>`.
  - The obfuscation map comes from `--extra-gen-snapshot-options=--save-obfuscation-map=<file>`.
  - Obfuscation works only in release mode; web doesn't support it. (Page updated 2026-08-25; [docs](https://docs.flutter.dev/deployment/obfuscate).)
- **[V] How Sentry symbolicates Dart AOT.**
  - Split-debug-info builds print `build_id: '…'`, `isolate_dso_base: …` and `#NN abs <pc> _kDartIsolateSnapshotInstructions+0x…` frames.
  - The SDK parses them (`sentry_stack_trace_factory.dart`, `utils/stacktrace_utils.dart`) and attaches a synthetic `DebugImage` (`debug_images/load_dart_debug_images_integration.dart`).
  - The server then resolves native frames against uploaded Dart symbol files.
  - `sentry_dart_plugin` uploads symbols (`upload_debug_symbols`, `symbols_path`). `dart_symbol_map_path` makes "obfuscated Flutter issue titles readable on iOS and Android" (plugin ≥ 3.2.0; [docs](https://docs.sentry.io/platforms/dart/guides/flutter/debug-symbols/dart-plugin/)).
  - JVM frames go through the Android Gradle plugin.
- **[V] OTA interaction.**
  - Shorebird patches produce a new AOT image. The CLI keeps a patch's `--split-debug-info` output beside its release (`split_debug_info.dart`) and builds its own SBSY symbol index for server-side lookup (`symbols/sbsymbols.dart`).
  - Users reported unreadable Crashlytics traces for Android patches ([#3500](https://github.com/shorebirdtech/shorebird/issues/3500)).
  - Shorebird's updater also uploads identifier-free crash frames tagged with `patch_number` (`updater/library/src/crash_reporting.rs`; `POST /api/v1/patches/crashes`). That overlaps with our observability module.
- **[V] Performance.**
  - `SchedulerBinding.addTimingsCallback` delivers `FrameTiming` batches "approximately once a second in release mode" ([API](https://api.flutter.dev/flutter/scheduler/SchedulerBinding/addTimingsCallback.html)).
  - Sentry tracks slow and frozen frames (frozen ≥ 700 ms, `frames_tracking/sentry_delayed_frames_tracker.dart`) and app start from `FrameTiming` (`app_start/`).
  - TTID/TTFD and HTTP spans are in Sentry's Flutter SDK per [03](./03-observability.md) [V there].
- **[P] Our SDK.**
  - A Dart package on the shared native Android/iOS crash SDKs.
  - Hooks: the three error hooks plus a zone.
  - Release identity: `{nativeVersion, nativeBuild, runtimeId, otaProvider, otaReleaseId|shorebirdPatch}`.
  - CLI uploads Dart symbols and the obfuscation map **per native build and per patch**, keyed by `build_id`.
  - Frame and app-start metrics come from `FrameTiming`.

---

## 8. Recommendation

### 8.1 Decision: how do we "support Flutter"?

| Option | Pros | Cons | Risks |
|---|---|---|---|
| **1. Tiered: fork-free Tier 1 + Shorebird integration for code push** [P, recommended] | Ships in V1 using official packages (rfw, webview_flutter). No toolchain to maintain. Unique value is release-health correlation across Shorebird patches. Legal | No code push of our own. Tier 2 depends on a third party | Shorebird API/ToS changes. Partnership may not happen; the "BYO Shorebird" fallback still works |
| 2. Own engine fork | Full control; self-host story | iOS impossible without building an interpreter. Android path conflicts with our rule 1. 4 minors + 36 hotfixes in 2026 to track [V] | Store risk on us. Multi-year cost. Head-on competition |
| 3. Tier 1 only (no code push) | Simplest | Weak against Shorebird for teams that need Dart fixes | Flutter demand unmet |
| 4. flutter_eval as primary code push | Fork-free, interpreted | Requires app restructuring into hot-swap points. Bus factor 1. Python-like speed | Maintenance abandonment. Unsupported widgets |

**Why option 1 wins [P].** It is the only option that is legal, policy-consistent with our own rules, and shippable in V1. It also turns Shorebird from a competitor into a data source for our differentiator (G6 crash-aware rollout, [02 §2](./02-competitors-security-cost.md#2-competitor-landscape-a2)).

### 8.2 Tiers and roadmap placement

| Tier | Capability | Mechanism | Roadmap | Feasibility | Effort [A] | Risk |
|---|---|---|---|---|---|---|
| **0** | Flutter observability SDK | Error hooks, Dart symbol upload, FrameTiming, release identity | **V1**, already planned in [REPORT §25.3](./REPORT.md#25-mvp-scope-v1-roadmap-enterprise-roadmap) | High [V hooks exist] | 2 eng × 3 mo | Low |
| **1** | Signed content, config and RFW SDUI updates | `@ota/adapter-flutter` + `ota_flutter` Dart SDK on the shared native engine | **V1** (with or right after Capacitor) | High [V rfw official] | 2 eng × 2–3 mo | Low. RFW format is best-effort compatible [V] |
| **1.5** | Interpreted Dart at declared hot-swap points (Labs) | `flutter_eval` `.evc` as `interpreted-bundle` | **Post-V1, POC-gated** | Medium [A] | 1 eng × 2 mo POC | Medium. Bus factor, perf, policy wording |
| **2a** | "Bring your own Shorebird": orchestrate, observe, correlate | CLI pass-through, SDK patch tagging, dashboard | **V1+** (cheap) | High [V APIs exist] | 1 eng × 1–2 mo | Low–medium. Undocumented HTTP API |
| **2b** | Partnership / resell Shorebird code push | Commercial agreement, webhooks, health-driven rollback | **Enterprise roadmap** (≈ month 12–18) | Unknown (business) | BD-led | Contract |
| ✘ | Own engine fork / interpreter | — | **Not planned** | Low (iOS) [V/A] | ≥ 4–6 eng, multi-year [A] | High |

### 8.3 Adapter contract implications [P]

- **Runtime ID** (opaque to the backend, as in [REPORT §10.1](./REPORT.md#101-shape)):
  `runtimeId = "flt:" + sha256(flutterFrameworkRevision, engineRevision, dartSdkVersion, platform, nativeVersion, nativeBuild, nativePluginSet, rfwCatalogHash, evalBindingsHash?)`.
  - `flutter --version --machine` supplies the framework, engine and Dart revisions [A: standard tool output].
  - `nativePluginSet` comes from the resolved plugin list.
  - `rfwCatalogHash` hashes the names and argument schemas of local widget libraries registered at build time.
  - Any engine or plugin change forces a new runtime ID, matching the "Flutter version needs a store release" rule [V FAQ].
- **Kinds and roles.** `UpdateKind`: `content | config | sdui | web-assets` in Tier 1, plus `interpreted-bundle` (`.evc`) in Tier 1.5. Roles reuse `content`, `config`, `asset`, `sdui-schema`, plus `launch` for `.evc`. There is still **no `native-lib` role**, so `libapp.so` or `.vmcode` uploads are rejected by schema.
- **Capabilities.** `activation: ['reload','next-cold-start']` (RFW reloads in place). `releaseIdentityBeforeJs` becomes "before first frame". `healthSignal: 'first-screen'` uses the first `FrameTiming` after `RemoteWidget` mount.
- **External provider.** Add `externalProvider?: { id: 'shorebird'; releaseVersion: string; patchNumber?: number }` to release identity. This lets the observability module group by Shorebird patch even though we don't deliver it.

```ts
// Additions to @ota/adapter-api (sketch) [P]
export type UpdateKind = 'interpreted-bundle' | 'web-assets' | 'content' | 'config' | 'sdui';
export interface FlutterAdapterMetadata {
  flutter: { framework: string; engine: string; dart: string };
  rfw?: { formatVersion: string; catalogHash: string; libraries: string[] }; // validated server-side with rfw's dart:ui-free parser
  eval?: { evcVersion: string; bindingsHash: string; hotSwapIds: string[] }; // Tier 1.5 only
  externalProvider?: { id: 'shorebird'; appId: string };                     // Tier 2a: orchestrated, never hosted by us
}
```

```dart
// Device side (sketch) [P]: a thin Dart HostBinding over the shared Kotlin/Swift UpdateEngine via a federated plugin.
abstract interface class OtaFlutter {
  Future<void> init(OtaConfig config);                 // reads verified selection from native engine
  String get runtimeId;                                // must equal build-side resolveRuntimeId()
  Future<Directory> contentDir();                      // verified, read-only
  Future<Map<String, Object?>> config();
  Stream<RemoteWidgetLibraryUpdate> rfwLibraries();    // signed .rfw blobs for Runtime.update()
  void reportHealthy();                                // after first frame of updated surface
  ReleaseIdentity get releaseIdentity;                 // includes shorebirdPatch when present (readCurrentPatch)
}
```

### 8.4 Recommended architecture

```mermaid
flowchart TB
  subgraph DevCI["Developer / CI"]
    CLI["ota CLI core"] --> AF["@ota/adapter-flutter<br/>runtimeId = flt:sha256(engine, dart, plugins, rfwCatalog)"]
    AF --> RFWC["rfw encoder / validator<br/>(dart:ui-free formats lib)"]
    AF --> SYM["Dart SYMBOLS + obfuscation map upload<br/>(per native build and per patch)"]
    CLI -. "Tier 2a pass-through" .-> SBCLI["shorebird release / patch<br/>(customer's Shorebird account)"]
  end
  subgraph Backend["Universal backend (framework-agnostic)"]
    API["Control API<br/>roles: content, config, sdui-schema, asset, launch(.evc, Labs)<br/>no native-lib role"]
    DEV["Device API native-v1<br/>signed head + manifests"]
    OBS["Observability ingest + symbolication<br/>(build_id-keyed Dart symbols)"]
    RH["Release health<br/>groups by runtimeId / otaRelease / shorebirdPatch"]
    SBI["Shorebird connector (Tier 2a/2b)<br/>reads patches, triggers rollback via customer token [A]"]
  end
  subgraph Device["Flutter app on device"]
    DART["ota_flutter (Dart)<br/>RemoteWidget + Runtime, content, config"]
    ENG["Shared native UpdateEngine (Kotlin/Swift)<br/>verify sig + SHA-256, read-only storage, rollback"]
    OSDK["Obs SDK: FlutterError.onError,<br/>PlatformDispatcher.onError, FrameTiming"]
    SBENG["Shorebird engine + updater<br/>(only if customer uses Shorebird)"]
  end
  RFWC --> API
  AF --> API
  SYM --> OBS
  DART <--> ENG
  ENG --> DEV
  DEV --> API
  OSDK --> OBS
  OSDK -. "readCurrentPatch()" .-> SBENG
  SBENG -. "patches from Shorebird CDN (not us)" .-> SBCDN["api.shorebird.dev / cdn.shorebird.cloud"]
  OBS --> RH
  SBI --> SBCDN
  RH --> SBI
```

---

## 9. POC plan

| POC | Objective | Prerequisites | Experiments | Success criteria | Complexity |
|---|---|---|---|---|---|
| **F1 — RFW SDUI end to end** | Prove Tier 1 lifecycle: publish → verify → render → health → rollback | rfw 2.0.0, Flutter ≥ 3.44 [V], shared native engine from POC 3/4 | (1) Encode `.rfwtxt`→`.rfw` in CLI, sign, upload. (2) Device verifies and calls `Runtime.update()`. (3) Corrupt signature → rejected. (4) Catalog mismatch → runtimeId differs → not offered. (5) Render error → `ErrorWidget` → health fail → last-known-good | Conformance kit passes. Update visible without restart. Tamper/replay/freeze cases rejected | Medium |
| **F2 — Flutter observability + symbols** | Symbolicated Dart AOT crashes keyed to release identity | Obs ingest MVP | Obfuscated + split-debug-info build on arm64 Android and iOS. Parse `build_id`/`abs` frames; resolve with uploaded SYMBOLS; de-obfuscate titles with the map | ≥ 95 % frames resolved [A target]. Correct per-build symbol selection | Medium |
| **F3 — flutter_eval Labs** | Decide whether Tier 1.5 is viable | flutter_eval 1.0.1, sample app with 3 `HotSwap` points | Ship `.evc` via our engine. Measure frame time (FrameTiming), startup delta, `.evc` size. Test unsupported-widget fallbacks. App Review submission of a test app with disclosed updates | p95 frame build < 16 ms on mid-range device [A]. No crash on fallback. Clean review | Medium–high |
| **F4 — BYO Shorebird correlation** | Show crash-free-per-patch for a Shorebird app | Shorebird Hobby account (5,000 patch installs free [V 02]) | Tag events with `readCurrentPatch()`. Push a patch that throws. Detect regression in our release health. Attempt rollback via the customer-token API | Regression detected within the minimum-sample rules ([REPORT §14.3](./REPORT.md#143-auto-pause-on-release-health-p)). API endpoints confirmed or the gap documented | Low–medium |
| **F5 — Partnership discovery** (business) | Learn whether Shorebird will offer webhooks/OEM terms | F4 results | Structured conversation with Shorebird | Written answer on reselling, webhooks, health-driven rollback | Low (BD) |

No Flutter OTA support is claimed until F1 passes, per the brief.

---

## 10. Risks

| Risk | Likelihood | Impact | Mitigation [P] |
|---|---|---|---|
| Customers expect "Flutter code push" and see RFW as insufficient [A] | High | Medium | Clear tier naming. Tier 2a ships early |
| Shorebird changes its API/ToS or blocks integrations [A] | Medium | Medium | Integrate only through customer-owned tokens and public SDK calls. Keep Tier 1 independent |
| RFW binary/format changes break remote libraries [V best-effort] | Low–medium | Medium | Pin format version in metadata; golden tests in CI; runtimeId includes the catalog hash |
| flutter_eval abandoned (bus factor 1) [V/A] | Medium | Medium (Labs only) | Labs label; vendor-fork option (BSD-3) |
| Store reviewer treats interpreted Dart updates as a 2.5.2 violation [A] | Low–medium | High | Restrict to purpose-preserving changes; reviewer-notes template; Tier 1.5 opt-in |
| Android Shorebird patches judged non-compliant by Play [A] | Low | High for customers | We don't host them; document; legal review (Q3) |

---

## 11. Unresolved questions

1. **Does Shorebird publish a stable HTTP API** for listing patches and rolling back with a customer token? The CLI has `shorebird api` and `patches` commands [V], but no public API reference was read.
2. **Will Shorebird partner or resell?** The ToS licenses are non-transferable and non-sub-licensable [V]. Only a direct conversation answers this.
3. **Legal review.** Does orchestrating customers' Shorebird patches create any store-policy exposure for us? Is Shorebird's Android AOT `libapp.so` replacement within Play's VM/interpreter exception? No Google statement was found.
4. **Exactly where do the interpreter and linker live** (private `dart-sdk` fork, `aot_tools`)? I verified only that they are not public.
5. **RFW roadmap.** Will the Flutter team keep `rfw` maintained beyond 2.x, and will its catalog of supported widgets grow? Our compatibility hash depends on it.
6. **flutter_eval coverage** of Material 3 / `material_ui` widgets after the material split (rfw 2.0.0 migrated to `material_ui` [V]). This needs POC F3.
7. **Apple's stance** on interpreted Dart beyond Shorebird's claims (same open question as [01 Q1](./01-frameworks-delta-policy.md#10-unresolved-questions)).
8. **Real demand mix.** How many target customers need Dart logic changes rather than UI/content changes? This decides whether Tier 2b is worth BD effort. Needs customer interviews.
9. **Symbol volume.** What does per-patch Dart symbol storage cost at scale (several MB per ABI per patch [A])? Fold into [REPORT §20](./REPORT.md#20-cost-and-scale-ota--observability-combined).

---

## Sources (primary, read 2026-12-22)

- Shorebird: [FAQ](https://docs.shorebird.dev/code-push/faq/) · [Performance / link percentage](https://docs.shorebird.dev/code-push/performance/) · [Firewalls and mirrors](https://docs.shorebird.dev/system/firewalls-and-mirrors/) · [ToS PDF](https://shorebird.dev/legal/Terms%20of%20Service%20-%20Shorebird%20Code%20Push.pdf) · [Handbook, engineering](https://handbook.shorebird.dev/departments/engineering/) · issues [#485](https://github.com/shorebirdtech/shorebird/issues/485), [#3469](https://github.com/shorebirdtech/shorebird/pull/3469), [#4552](https://github.com/shorebirdtech/shorebird/issues/4552), [#762](https://github.com/shorebirdtech/shorebird/issues/762), [#3500](https://github.com/shorebirdtech/shorebird/issues/3500) · repos [shorebird](https://github.com/shorebirdtech/shorebird), [updater](https://github.com/shorebirdtech/updater), [flutter fork DEPS](https://raw.githubusercontent.com/shorebirdtech/flutter/shorebird/dev/DEPS), [fork shorebird.cc](https://github.com/shorebirdtech/flutter/blob/shorebird/dev/engine/src/flutter/shell/common/shorebird/shorebird.cc) · [Codemagic integration](https://docs.codemagic.io/flutter-distributing/shorebird/)
- Flutter: [#14330](https://github.com/flutter/flutter/issues/14330) · [Deferred components](https://docs.flutter.dev/perf/deferred-components) · [Errors](https://docs.flutter.dev/testing/errors) · [Obfuscate](https://docs.flutter.dev/deployment/obfuscate) · [addTimingsCallback](https://api.flutter.dev/flutter/scheduler/SchedulerBinding/addTimingsCallback.html) · [FontLoader](https://api.flutter.dev/flutter/services/FontLoader-class.html) · [Release channels](https://github.com/flutter/flutter/blob/master/docs/releases/Flutter-build-release-channels.md) · [Release list JSON](https://storage.googleapis.com/flutter_infra_release/releases/releases_macos.json) · [rfw source](https://github.com/flutter/packages/tree/main/packages/rfw) · [rfw on pub.dev](https://pub.dev/packages/rfw) · [webview_flutter](https://pub.dev/packages/webview_flutter)
- Interpreters: [dart_eval](https://github.com/ethanblake4/dart_eval) · [flutter_eval](https://github.com/ethanblake4/flutter_eval) · [hetu_script](https://pub.dev/packages/hetu_script) · [wasm_run_flutter](https://pub.dev/packages/wasm_run_flutter)
- Sentry: [sentry-dart](https://github.com/getsentry/sentry-dart) · [Upload debug files](https://docs.sentry.io/platforms/dart/guides/flutter/upload-debug/) · [Dart plugin](https://docs.sentry.io/platforms/dart/guides/flutter/debug-symbols/dart-plugin/)
- Store policy texts: see [01 §9.1](./01-frameworks-delta-policy.md#91-quoted-primary-texts-v) (Apple Guidelines and DPLA, Google Play Device and Network Abuse)
