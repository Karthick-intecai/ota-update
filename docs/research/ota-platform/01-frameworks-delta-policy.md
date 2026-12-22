# 01 — Frameworks, Zepto Delta deep dive, and platform policy

**Research date:** 2026-12-22
**Scope:** Brief Part A, sections A1 (every framework) and A7 (platform policy and compliance), plus a source-level analysis of Zepto Delta. Competitors, pricing, security threat modelling and observability are covered in other documents.
**Method:** Shallow clones (`git clone --depth 1`) into a scratchpad. I read the source and ran none of the build scripts. Official docs and policy pages were fetched on the research date. Repo contents were treated as data, not instructions.

## Labels

| Label | Meaning |
|---|---|
| **[V]** Verified | Checked in source code or on an official page on 2026-12-22. A URL is given. |
| **[A]** Assumption | Inferred or recalled. Not confirmed against a primary source today. |
| **[P]** Proposed | A design recommendation for our platform. |

## Source snapshot (commits read)

| Repo | Commit | Last commit | License |
|---|---|---|---|
| zepto-labs/react-native-delta | `d17e6bd` | 2026-07-01 | MIT text headed "Copyright (C) 2026, Zepto Limited. All rights reserved." GitHub's license detection reports `NOASSERTION`. |
| zepto-labs/delta-cli | `1ae2a1b` | 2026-07-01 | same as above |
| zepto-labs/delta-server | `3d11000` | 2026-07-01 | same as above |
| expo/expo (`packages/expo-updates` v59.0.2 and docs) | `aaca462` | 2026-12-22 | MIT |
| expo/custom-expo-updates-server | `feb29fc` | 2025-09-17 | MIT |
| lynx-family/lynx | `1edcfc9` | 2026-12-22 | Apache-2.0 |
| margelo/nitro (`mrousavy/nitro` now 301-redirects here) | `970d7d4` | 2026-12-21 | MIT |
| expo/exact (sparse: `delivery/`, `sdui/`) | `4d57621` | 2026-12-21 | MIT |

> **Correction to the brief [V]:** `https://github.com/bytedance/lynx` is not the Lynx UI framework. It is "Lynx: Towards High-Fidelity Personalized Video Generation", a video-generation research repo (page title checked 2026-12-22). The cross-platform Lynx framework lives at **https://github.com/lynx-family/lynx**, and that is the repo analysed here.

---

## 1. Executive findings

1. **[V] Delta is a CodePush-style JS bundle updater for RN, built on bsdiff/bspatch.** Integrity is checked with MD5 only. Nothing is signed. The update-check endpoint is unauthenticated and cached on CloudFront. The only automatic crash recovery is on Android, triggered by a few Hermes/JNI error strings. iOS has none.
2. **[V] Delta's most interesting idea** is to compile each OTA bundle with Hermes `-base-bytecode <previous bundle>` ([BundleManager.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/src/utils/BundleManager.ts)). This keeps successive bytecode files similar so bsdiff patches stay small. It also uploads the store build's own bundle as a "native release", so even the first OTA can be a patch.
3. **[V] Expo now ships bsdiff patching inside stock `expo-updates`.** It uses an RFC 3229-style `A-IM: bsdiff` request header, a `226`/`im: bsdiff` response, and an `expo-base-update-id` response header. This is in the client source but **not in the published protocol spec**.
4. **[V] A third-party server can serve stock `expo-updates` clients.** The protocol (Expo Updates v1) is published for "organizations that wish to manage their own update server", and Expo maintains a reference server. Channels, branches and rollouts are server-side concepts. The client only sends headers such as `expo-channel-name`.
5. **[V] Policy is consistent across both stores.** Interpreted code (JS/bytecode run by an interpreter or VM) may be downloaded, with conditions. Native executable code may not. Apple: DPLA 3.3.1(B) and Guideline 2.5.2. Google: Device and Network Abuse policy and Android 14's read-only rule for dynamically loaded code.
6. **[V] "Expo Exact" is real.** It is `expo/exact`, a pre-1.0, Rust-based, "agent-native" app runtime first published in November 2026. It has its own built-in signed OTA delivery (Ed25519, SHA-256, crash markers, rollback). It is not a variant of expo-updates.

---

## 2. Framework capability matrix

"OTA of logic" means changing app behaviour without a store release, within store policy.

| Framework | What can be updated OTA | Mechanism | Native change → new binary? | Existing OTA tooling | Evidence |
|---|---|---|---|---|---|
| **React Native (bare)** | JS bundle (Hermes bytecode or plain JS) and bundled assets | Replace the bundle path returned to `ReactNativeHost`/`bundleURL` | Yes | CodePush forks, Delta, expo-updates (also usable in bare RN) | [V] Delta source; [V] [Expo integration doc](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/integration-in-existing-native-apps.mdx) |
| **Expo (managed / CNG / bare)** | JS bundle (launch asset) and assets listed in the manifest | Expo Updates protocol v1 plus a bsdiff extension | Yes. Guarded by `runtimeVersion` (policies: `appVersion`, `nativeVersion`, `fingerprint`) | EAS Update, or any conformant custom server | [V] spec, source (§5) |
| **Native Android (Kotlin/Java)** | Remote config, server-driven UI, content, WebView/JS content. Dynamic feature modules only through Play. | Data and interpreters only. Feature modules must ship in the AAB that Play signs and serves. | Yes, for any DEX/.so change outside Play | Play Feature Delivery, Play Asset Delivery, In-app updates (all need Play) | [V] Play policy; [V] [Feature Delivery](https://developer.android.com/guide/playcore/feature-delivery) |
| **Native iOS (Swift/ObjC)** | Remote config, SDUI, downloadable content, WKWebView/JavaScriptCore-interpreted logic (with conditions) | Data and interpreters only | Yes, for any Swift/ObjC/native change | None first-party. App Store/TestFlight only. | [V] DPLA 3.3.1(B), Guideline 2.5.2 |
| **Lynx** | Template bundle (`.lynx.bundle`: compiled main-thread code plus JS background code) | App code chooses the bytes or URL passed to `LynxView loadTemplate…` / `TemplateBundle.fromTemplate(byte[])`. `LynxTemplateProvider` is a pluggable loader. | Yes, for native modules or engine upgrades | No first-party OTA service found | [V] Lynx source (§7.3) |
| **Nitro Modules** | Only the JS that calls Nitro HybridObjects, which is just part of the RN bundle | Same as RN | Yes. Every `.nitro.ts` spec change regenerates C++/Swift/Kotlin. | Covered by the RN/Expo adapter | [V] Nitro README; [A] fingerprint must cover the generated code |
| **Expo Exact** | "Contract" plans and TypeScript compiled to `.ibc` for the `ibex3` engine | Own signed delivery crate | Pre-1.0; host binary changes need a new build [A] | Built into Exact | [V] Exact README and `delivery/` |
| **Capacitor / Ionic** | Web layer (HTML/CSS/JS) | Swap the web asset directory served to the WebView | Yes (plugins, native project) | Ionic Appflow Live Updates, Capawesome Cloud, Capgo [A] | [V] [Appflow docs](https://ionic.io/docs/appflow/deploy/intro); [V] [Capawesome](https://capawesome.io/docs/cloud/live-updates/) |
| **NativeScript** | JS bundle and app files | CodePush-derived "AppSync" plugin and server | Yes | `nativescript-app-sync`, possibly stale (≈2 years without a push per ecosyste.ms) | [A] [npm](https://www.npmjs.com/package/nativescript-app-sync), [blog](https://blog.nativescript.org/enable-live-updates-of-your-ios-and-android-apps-using-nativescript-appsync/) |
| **Flutter** | No first-party code push. Shorebird patches Dart code (interpreter on iOS) and, on Flutter ≥ 3.50.2, `pubspec.yaml` assets. | Modified Flutter toolchain/engine, hosted service only | Yes (native code, Flutter version) | Shorebird (hosted only; no self-hosting) | [V] [Shorebird FAQ](https://docs.shorebird.dev/code-push/faq/) |

---

## 3. Zepto Delta deep dive (reference only — we are not forking it)

### 3.1 Architecture overview [V]

```mermaid
flowchart LR
  subgraph Dev["Developer machine / CI (needs AWS creds)"]
    G[Gradle delta.gradle / Xcode Ruby scripts] --> CLI[delta-cli]
    CLI -->|react-native bundle + hermesc -base-bytecode| B[bundle zip]
    CLI -->|bsdiff-node diffSync vs each LIVE/native bundle| P[patch zips]
  end
  CLI -->|PutObject| S3[(S3 bucket)]
  CLI -->|lambda:Invoke direct, IAM| L[Lambdas: create/update release, registry, invalidate]
  L --> DDB[(DynamoDB AppReleases)]
  App[RN app + react-native-delta] -->|GET /Prod/api/v1/check_update| CF[CloudFront]
  CF -->|cache 7d default, keyed on query| APIGW[API Gateway] --> CU[checkUpdate Lambda] --> DDB
  App -->|GET patch/bundle zip| CF --> S3
```

- **Public surface [V]:** exactly one HTTP API event, `GET /api/v1/check_update` ([template.yaml](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/template.yaml), single `Type: Api`). It has no `Auth` block.
- **Admin surface [V]:** the other eight Lambdas (`GetRegistryList`, `GetReleaseList`, `GetReleaseLatestPatch`, `PostReleaseUpdate`, `PostReleaseCreate`, `PostRegistryUpdate`, `PostRegistryCreate`, `InvalidateCache`) have no HTTP events. The CLI calls them directly with `@aws-sdk/client-lambda` `InvokeCommand` ([LambdaManager.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/src/api/LambdaManager.ts)). Authorization is therefore AWS IAM. There is no tenant, user or RBAC model.
- **Storage [V]:** one DynamoDB table, PK `AppId`, SK `ReleaseVersion`. Registry rows share the table under key `0000-00`. S3 sits behind CloudFront with OAC ([model.ts](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/src/data/model.ts), [helpers.ts](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/src/utils/helpers.ts)).

### 3.2 Versioning and manifest model [V]

| Concept | Meaning | Source |
|---|---|---|
| `appVersion` | Native `versionName` / `CFBundleShortVersionString`. A mismatch with the cache causes a fallback to the embedded bundle. | [DeltaUpdateManager.kt](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/DeltaUpdateManager.kt) |
| `jsVersion` | Integer chosen by hand (`DELTA_JS_VERSION` / `DeltaJsVersion`). This is the **native-compatibility key**, the equivalent of Expo's runtimeVersion. | [README](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/README.md) |
| `bundleVersion` | Monotonic integer per `jsVersion`, taken from the server's latest value + 1 at build time | [createRelease.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/src/commands/createRelease.ts) |
| `ReleaseVersion` key | `"%04d-%02d"`, taking the **last 4 digits of jsVersion and the last 2 of bundleVersion** | [helpers.ts `getReleaseVersionKey`](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/src/utils/helpers.ts) |
| Patch key | `patch-<new 2-digit>-<old 2-digit>` | same file, `getPatchKey` |

The embedded manifest is generated at build time into `assets/manifest.json`:
`{appId, appVersion, jsVersion, bundleVersion, hash}`, where `hash` is an **MD5** hex of the bundle ([generateManifest.js](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/scripts/generateManifest.js)).

The client keeps a "cache manifest" in SharedPreferences/UserDefaults with a `status` drawn from `PATCH_UNZIPPED, PATCH_UNZIPPED_FAILED, PATCH_APPLIED, PATCH_FAILED, BUNDLE_UNZIPPED(_FAILED), READY_TO_INSTALL, INSTALLED, ROLL_BACK` ([BundleStates.kt](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/BundleStates.kt)). A separate **temp manifest** lets an interrupted download/patch resume on the next launch (`validateStatusOfInProgressUpdate`).

**[A] Limitation found by reading:** the 2-digit truncation means bundleVersion 100 would produce key `xxxx-00` and collide with the native release. That caps it at 99 OTA releases per `jsVersion`. The 4-digit jsVersion has the same problem at 10 000. I saw no guard in the code.

### 3.3 Check-update API [V]

`GET {DELTA_SERVER_URL}/api/v1/check_update?appId&jsVersion&bundleVersion&bucket&iu` ([DeltaUtils.kt `getCheckUpdateUrl`](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/DeltaUtils.kt)).

Server logic ([checkUpdate/app.ts](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/src/api/checkUpdate/app.ts)):
- Query `AppId = :appId AND begins_with(ReleaseVersion, "<jsVersion>-")`.
- Filter `(BundleVersion = current AND state IN (DISABLED, DELETED)) OR (BundleVersion > current AND state = LIVE AND Rollout >= bucket)`. Internal users (`iu=true`) also get STAGING releases and skip the bucket check.
- If the device's current bundle is disabled or deleted, the response is `{rollback: true}`. Otherwise the highest bundleVersion wins, and the response carries `{isUpdateAvailable, hash, bundleVersion, patchUrl?, bundleUrl}`. `isMandatory` is hard-coded to `false`.

**Rollout bucketing [V]:** `bucket = roundUpTo10(|murmur3_32(ANDROID_ID or identifierForVendor, seed = jsVersion + bundleVersion)| % 100)`. Rollout granularity is therefore **10 %**. The seed comes from the *device's current* version, so a device's bucket reshuffles after each install ([DeltaUtils.kt `getBucketForDevice`](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/DeltaUtils.kt)).

**Caching [V]:** CloudFront caches `/Prod/*api/*` with query keys `appId,bucket,bundleVersion,iu,jsVersion,is`, `MinTTL 60`, `DefaultTTL 604800` (7 days) ([template.yaml](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/template.yaml)). Publishing, rollout changes and rollbacks need an explicit `invalidateCache` (CLI command, then a CloudFront invalidation Lambda). The cache key has only ~10 bucket values × versions, which gives a very high hit rate. **[A]** The trade-off: if invalidation fails or is forgotten, a halt or rollback can take up to 7 days to reach devices.

### 3.4 Patch generation (CLI) [V]

From [BundleManager.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/src/utils/BundleManager.ts) and [createRelease.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/src/commands/createRelease.ts):

1. `npx react-native bundle --dev false --minify false --assets-dest … --sourcemap-output …`.
2. `hermesc -emit-binary -O -output-source-map … [-base-bytecode <newest LIVE/native bundle>]`. Source maps are composed with RN's `compose-source-maps.js`.
3. Zip the bundle and assets (`adm-zip`). Hash the **bundle** with MD5.
4. For **every** past bundle that is LIVE or a native release, run `bsdiff.diffSync(old, new, index.patch)` using **`bsdiff-node` ^2.5.0** ([package.json](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/package.json)). Each patch zip also contains **all the new assets, undiffed**. Asset diffing is an open request: [delta-server#4](https://github.com/zepto-labs/delta-server/issues/4).
5. Upload to S3, then invoke `createRelease`.

"Native release" bundles are uploaded straight from the Gradle (`createAndroidNativeBundle`, after `assemble/bundle<Variant>` when `-PdeltaBuild=true`) or Xcode archive post-action ([delta.gradle](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/delta.gradle), [upload_delta_bundle.rb](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/scripts/ios/upload_delta_bundle.rb)). This is what the community calls "zero release" patching. Side effect: **[V]** a release build of the app requires AWS credentials and network access to the backend ([generateManifest.js](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/scripts/generateManifest.js) shells out to `delta-cli setNativeBundleVersion`).

CLI commands [V] ([bin/index.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/bin/index.ts)): `createBundleRelease`, `updateRelease` (`--rollout`, `--releaseState`, `--defaultRelease`), `listReleases`, `listRegistries`, `createRegistry`, `invalidateCache`, `setNativeBundleVersion`, `createAndroidNativeBundle`, `createIosNativeBundle`. Config lives in `delta.config.json` (S3 bucket and Lambda function names).

Release states [V]: `CREATED 0 → STAGING 10 → LIVE 20 ⇄ HALTED 25 → DISABLED 30 → DELETED 40`, with an enforced transition map ([model.ts](https://github.com/zepto-labs/delta-server/blob/3d110006c693de70009e745462d8b2ae52d04009/src/data/model.ts)). The CLI model does not know `HALTED` ([models.ts](https://github.com/zepto-labs/delta-cli/blob/1ae2a1b17ea745dda064e0cd36fa805cd8b45403/src/api/models.ts)).

### 3.5 Patch application and install (device) [V]

- **Android:** prebuilt AAR `com.smart.library.util:bspatch:0.0.4` vendored in `maven-repo/` ("16KB page size support") and called as `BSPatchUtil.bspatch(old, new, patch)`. The client copies the current bundle (or the embedded `assets://index.android.bundle`) into `temp/` first, then patches into `unzip/` ([DeltaUtils.kt](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/DeltaUtils.kt)). Success is tested as `result != -1`. Any failure falls back to downloading the full bundle (`PATCH_FAILED → downloadAndApplyBundle`).
- **iOS:** CocoaPod `bspatch-ios ~> 0.1.0` (C, needs `:modular_headers => true`), with `ZIPFoundation`, `CryptoSwift` (MD5) and `MurmurHash-Swift` ([podspec](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/react-native-delta.podspec), [DeltaUtils.swift](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/ios/DeltaUtils.swift)). The MD5 is computed over the whole file loaded into memory as `Data`.
- **Verification:** the reconstructed bundle's **MD5** is compared with the server-supplied `hash`, both before and after copying to the final folder. The server-sent hash arrives over the same unauthenticated channel as the URLs.
- **Unzip safety:** zip-slip checks on both platforms (canonical-path check in [FileUtil.kt](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/FileUtil.kt); "Zip Slip detected" in [FileUtil.swift](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/ios/FileUtil.swift)).
- **Activation:** the new bundle is marked `READY_TO_INSTALL` and used on the **next cold start**. `getJSBundlePath()` returns `<files>/delta/<js>-<bundle>/index.android.bundle` (or `main.jsbundle`) and flips the state to `INSTALLED`. Nothing re-verifies the bundle at launch. There is no immediate-reload API.
- **Networking:** Android uses OkHttp (host app can inject a client through `IDeltaDelegate.getHttpClient()`). iOS uses `URLSession` with `httpMaximumConnectionsPerHost = 1`. Downloads are single requests with no resume or range support. The update check runs in a coroutine / GCD background queue that the host app triggers by calling `checkUpdate()`. There is no OS-scheduled background check.

### 3.6 Rollback and crash detection [V]

| Path | Android | iOS |
|---|---|---|
| Server-driven (`rollback:true` when the current bundle is DISABLED/DELETED) | Marks `ROLL_BACK`. Next launch uses the embedded bundle and deletes the OTA. | Same |
| App version changed (store update) | Deletes the OTA bundle and falls back to the embedded one | Same |
| Crash auto-recovery | `GlobalUncaughtExceptionHandler` wraps the default handler. **Only** for `com.facebook.jni.CppException` whose message contains "bytecode version", "Buffer is smaller", "BatchedBridge…", or "Compiling JS failed". It then clears the bundle and chains to the previous handler (Crashlytics/Sentry). ([source](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/android/src/main/java/com/delta/GlobalUncaughtExceptionHandler.kt)) | **None.** No exception or signal handler in `ios/`. |
| JS runtime errors (e.g., `TypeError` on launch) | Not handled | Not handled |
| Launch health check / "content appeared" | None | None |

Rollback always goes **back to the embedded bundle**, never to the previous OTA.

### 3.7 JS API and events [V]

`checkUpdate()`, `getManifestData(): Promise<string>`, `updateUserType(bool)` and `getUserType()` ([src/index.ts](https://github.com/zepto-labs/react-native-delta/blob/d17e6bd249d21380cfd8aac999311bee8fa843fc/src/index.ts)). This is an old-architecture `NativeModules` bridge, not a TurboModule spec. Lifecycle telemetry is limited to the native delegate `onEventOccurred(name, params)` with ~20 documented events (README "Events"). There is no first-party analytics backend.

### 3.8 Privacy footprint [V]

The SDK reads `Settings.Secure.ANDROID_ID` and `identifierForVendor` for bucketing and uses `UserDefaults`. The pod ships **no `PrivacyInfo.xcprivacy`**; only the example app has one. Compare with `expo-updates`, which ships [ios/PrivacyInfo.xcprivacy](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/ios/PrivacyInfo.xcprivacy) declaring `DeviceID`, `CrashData` and `NSPrivacyAccessedAPICategoryUserDefaults` / `CA92.1`.

### 3.9 Issues and PRs (via GitHub REST API, 2026-12-22) [V]

Stars: SDK 116, CLI 30, server 53. The last push to any of the three repos was 2026-07-07.
- [react-native-delta#3 "Expo Support"](https://github.com/zepto-labs/react-native-delta/issues/3): there is no config plugin. A maintainer says contributions are welcome.
- [react-native-delta#2](https://github.com/zepto-labs/react-native-delta/issues/2) and [PR #1](https://github.com/zepto-labs/react-native-delta/pull/1), unmerged: a community audit claims 14 bugs. I confirmed by reading that two of the claimed code patterns exist:
  - `Delta.getJSBundlePath()` on iOS returns `URL(string: bundlePath)` for a filesystem path, not `URL(fileURLWithPath:)`.
  - `DeltaDefaults.setCacheManifestData(nil)` encodes `nil` rather than calling `removeObject`.
  - **[A]** Whether these break at runtime depends on RN's `isFileURL` handling and on `JSONEncoder`'s top-level `nil` behaviour. I did not run them. The claimed Android `===`-on-enum bug is **not** a bug (Kotlin enum identity equality is correct).
- [delta-server#4](https://github.com/zepto-labs/delta-server/issues/4): asset diffing is missing. A maintainer says "We are currently working on this."

### 3.10 Delta lifecycle (sequence)

```mermaid
sequenceDiagram
  autonumber
  participant App as RN App (native)
  participant SDK as react-native-delta
  participant CF as CloudFront (7d cache)
  participant L as checkUpdate Lambda
  participant S3 as S3 (zips)
  App->>SDK: Application.onCreate → Delta.initialize()
  App->>SDK: getJSBundlePath()
  SDK-->>App: OTA path if cache.appVersion==current && status!=ROLL_BACK && file exists, else embedded
  Note over SDK: READY_TO_INSTALL → INSTALLED
  App->>SDK: checkUpdate() (background)
  SDK->>SDK: resume temp-manifest state machine if interrupted
  SDK->>CF: GET /api/v1/check_update?appId&jsVersion&bundleVersion&bucket&iu
  CF->>L: (cache miss) forward
  L-->>CF: {rollback} | {isUpdateAvailable, hash(MD5), patchUrl?, bundleUrl}
  CF-->>SDK: response
  alt rollback
    SDK->>SDK: mark ROLL_BACK (embedded bundle next launch)
  else patch available
    SDK->>S3: GET patch zip (index.patch + full assets)
    SDK->>SDK: copy current/embedded bundle to temp, bspatch
    SDK->>SDK: MD5(new bundle)==hash ? READY_TO_INSTALL : full bundle
  else only bundle
    SDK->>S3: GET bundle zip → unzip → MD5 → READY_TO_INSTALL
  end
  Note over App: New bundle used on next cold start
  opt Android only: CppException with known Hermes message
    SDK->>SDK: clear bundle + manifest, chain to previous crash handler
  end
```

### 3.11 Reuse versus replace (conceptual only; no code reuse) [P]

| Idea | Verdict | Reason |
|---|---|---|
| Hermes `-base-bytecode` with bsdiff | **Reimplement independently** (high value) | Small patches for Hermes. Needs measurement in POC 1. |
| Upload the embedded (store) bundle at build time so the first OTA can be a patch | **Reimplement** | Expo does the same (SDK 58+). Confirms it is a sensible pattern. |
| Full-bundle fallback when patch or hash fails | **Keep the concept** | Basic robustness |
| Resumable on-disk install state machine | **Keep the concept, simplify** | Survives process death |
| Per-device deterministic bucketing | **Replace** | Use a stable seed per *rollout* (not per current version), finer than 10 % granularity, and sticky assignment |
| MD5 integrity | **Replace** | SHA-256 plus signed manifests (Ed25519/ECDSA). The manifest must be signed, not just hashed. |
| Unauthenticated, CDN-cached check endpoint with a 7-day TTL | **Replace** | Short-TTL or uncached decision API, with signed responses and per-app keys |
| IAM/Lambda-direct admin plane | **Replace** | Multi-tenant HTTP API with RBAC and audit |
| Rollback only to embedded; Android-only, string-matched crash detection | **Replace** | Launch health checks on both platforms and rollback to the last known good update (Expo's model, §5.6) |
| N patches per release (one per LIVE base) | **Rethink** | Precompute for top-N bases, generate the rest on demand (Expo's approach) |
| Build hooks that need cloud credentials during `assembleRelease` | **Replace** | Upload as a separate CI step |
| Old-arch `NativeModules` JS API | **Replace** | TurboModule/Expo Module with typed events |

---

## 4. Expo: expo-updates and the Expo Updates protocol

### 4.1 Protocol essentials [V] ([spec](https://docs.expo.dev/technical-specs/expo-updates-1/), source [expo-updates-1.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/technical-specs/expo-updates-1.mdx), "modificationDate: August 12, 2026")

- The spec says its audiences are "Expo Services and organizations that wish to manage their own update server to satisfy internal requirements."
- **Request:** `GET` with `expo-protocol-version: 1`, `expo-platform: ios|android`, `expo-runtime-version`, plus any stored `expo-server-defined-headers`. Optional `expo-expect-signature: sig, keyid="root", alg="rsa-v1_5-sha256"`.
- **Response:** `application/expo+json`/`json` (manifest only) or `multipart/mixed`, which can carry `manifest`, `extensions` (`assetRequestHeaders`) and `directive` parts. The required headers include `expo-protocol-version: 1`, `expo-sfv-version: 0`, `expo-manifest-filters`, `expo-server-defined-headers`, and a short `cache-control` (recommended "`private, max-age=0`").
- **Manifest:** `{id: UUID, createdAt, runtimeVersion, launchAsset, assets[], metadata, extra}`. Each asset `hash` is a "Base64URL-encoded SHA-256 hash". A conformant client "MUST verify" it.
- **Directives:** free-form `type`. Expo Services use `rollBackToEmbedded`. The client also parses `noUpdateAvailable` ([RemoteUpdate.kt](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/android/src/main/java/expo/modules/updates/loader/RemoteUpdate.kt)).
- **Assets:** must be immutable at their URL (the spec recommends `cache-control: public, max-age=31536000, immutable`) and should support gzip and Brotli.
- **Code signing:** signs the manifest and directive bodies, which transitively signs the assets. The certificate chain must root in a certificate embedded in the app. Only algorithm `rsa-v1_5-sha256` exists in source ([CodeSigningAlgorithm.kt](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/android/src/main/java/expo/modules/updates/codesigning/CodeSigningAlgorithm.kt)).

### 4.2 Unspecified-but-implemented client behaviour [V] ([FileDownloader.kt](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/android/src/main/java/expo/modules/updates/loader/FileDownloader.kt))

A custom server must know about these headers, which the spec does not mention:
- **Manifest request extras:** `Expo-Current-Update-ID`, `Expo-Embedded-Update-ID`, `Expo-Recent-Failed-Update-IDs` (an SFV list), `Expo-Extra-Params`, a truncated previous fatal error, `EAS-Client-ID`, `Expo-Updates-Environment`, `Expo-API-Version: 1`, and any configured `requestHeaders` (for example `expo-channel-name`).
- **bsdiff bundle patches:**
  - For the **launch asset only**, when `enableBsdiffPatchSupport` is set, the client sends `A-IM: bsdiff` plus `Expo-Current-Update-ID` / `Expo-Requested-Update-ID`.
  - The client accepts a patch when the response is `226` or has `im: bsdiff`, **and** `expo-base-update-id` equals the launched update ID.
  - It applies the patch with bundled BSPatch ([BSPatch.kt](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/android/src/main/java/expo/modules/updates/BSPatch.kt), [BSPatch.swift](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/ios/EXUpdates/BSPatch.swift)) and verifies SHA-256 of the **patched result** against the manifest hash.
  - Any mismatch falls back to a full download.
  - Defaults per the [bundle-diffing doc](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/bundle-diffing.mdx): on by default from SDK 56, and patches against the uploaded embedded bundle from SDK 58.
  - EAS precomputes a patch only against "the second-newest update on the channel" and generates the rest on demand.

### 4.3 runtimeVersion, channels, branches [V]

- **Runtime version policies:** `fingerprint` is supported in any workflow. `appVersion`/`nativeVersion` are **managed (CNG) only**. Bare projects must set the runtime version by hand: "runtime version policies are not supported" ([resolveRuntimeVersionAsync.ts](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/utils/src/resolveRuntimeVersionAsync.ts)). See also the [runtime-versions doc](https://docs.expo.dev/eas-update/runtime-versions/).
- **Channels:** the channel is just the `expo-channel-name` request header baked in at build time, or overridden at runtime with `Updates.setUpdateRequestHeadersOverride` ([channel-surfing.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/channel-surfing.mdx), [override.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/override.mdx)). The client does not know about **branches, channel→branch mapping or rollouts**. Those live on the EAS server.
- **Check timing:** `checkOnLaunch` ∈ `ALWAYS | WIFI_ONLY | ERROR_RECOVERY_ONLY | NEVER` ([UpdatesConfiguration.kt](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/android/src/main/java/expo/modules/updates/UpdatesConfiguration.kt)).
- **URL override:** `Updates.setUpdateURLAndRequestHeadersOverride` with `disableAntiBrickingMeasures` exists, but the docs warn: "Do not enable this in your production builds" ([override.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/override.mdx)).

### 4.4 Embedded bundle and selection [V]

- The build embeds an update (`app.manifest` plus the bundle). The client "will instead run the newest downloaded update, falling back to the update that was embedded inside the app at build time" ([how-it-works.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/how-it-works.mdx)).
- Launcher, loader and reaper selection policies are pluggable and filter-aware ([selectionpolicy/](https://github.com/expo/expo/tree/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/android/src/main/java/expo/modules/updates/selectionpolicy)). They apply `expo-manifest-filters` against manifest `metadata`.
- `assetPatternsToBeBundled` controls which assets go into an update ([asset-selection.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/asset-selection.mdx)).

### 4.5 Error recovery [V] ([error-recovery.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/error-recovery.mdx))

- Expo only catches fatal JS errors raised within **10 s of first render**.
- **If content has not yet appeared** (`CONTENT_APPEARED` / `RCTContentDidAppearNotification`) on the first launch of an update:
  - the update is marked failed;
  - the client starts a 5 s window to fetch a fix and reloads if one arrives;
  - otherwise it rolls back to "whichever one was most recently launched successfully";
  - if that is impossible, it crashes.
- **After content has appeared:** fix-forward only, with no automatic rollback, because a rollback could clash with persistent state the update may have migrated.
- Failed IDs are reported to the server in `Expo-Recent-Failed-Update-IDs`.
- The docs themselves warn that this "is subject to change and should not be relied upon".

### 4.6 Expo update lifecycle (sequence)

```mermaid
sequenceDiagram
  autonumber
  participant N as Native host (AppController)
  participant DB as expo-updates SQLite DB
  participant S as Update server (EAS or custom)
  participant CDN as Asset host
  N->>DB: select launchable update (filters, runtimeVersion) or embedded
  N->>N: launch JS bundle; start error-recovery watcher
  N->>S: GET manifest URL (expo-protocol-version:1, expo-platform, expo-runtime-version, expo-channel-name, Expo-Current-Update-ID, Expo-Embedded-Update-ID, Expo-Recent-Failed-Update-IDs, expo-expect-signature?)
  S-->>N: multipart: manifest (+expo-signature) | directive (rollBackToEmbedded/noUpdateAvailable) | 204
  N->>N: verify signature against embedded cert (if configured)
  loop each new asset
    N->>CDN: GET asset (A-IM: bsdiff for launch asset if enabled)
    CDN-->>N: 200 full | 226 im:bsdiff + expo-base-update-id
    N->>N: bspatch if patch; verify SHA-256 == manifest hash
  end
  N->>DB: mark update ready; store manifest filters & server-defined headers
  Note over N: Next launch (or Updates.reloadAsync) runs new update
  alt fatal JS error before CONTENT_APPEARED (≤10s)
    N->>DB: mark failed; try fetch fix (5s) else roll back to last successful
  end
```

### 4.7 Key question: can a third-party server serve stock expo-updates clients?

**Answer: yes, with caveats. [V]**
- The protocol is published and normative. The spec targets self-hosters.
- Expo maintains [custom-expo-updates-server](https://github.com/expo/custom-expo-updates-server). Its `pages/api/manifest.ts` signs manifests and directives with `signRSASHA256`, and its demo client sets `updates.url` and `codeSigningCertificate` ([manifest.ts](https://github.com/expo/custom-expo-updates-server/blob/feb29fc4ac1f5eb011bdfe95391190a91da4bb31/expo-updates-server/pages/api/manifest.ts), [app.json](https://github.com/expo/custom-expo-updates-server/blob/feb29fc4ac1f5eb011bdfe95391190a91da4bb31/expo-updates-client/app.json)). Its README cautions that it is a demonstration: "not guaranteed to be complete, stable, or performant enough", with no hands-on support.
- EAS-only conveniences do not come free: dashboard, build bookkeeping, `eas update` publishing, branches, rollouts and embedded-bundle upload ([standalone-service.mdx](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/docs/pages/eas-update/standalone-service.mdx)). We would need our own CLI publisher, for example one that consumes `npx expo export` output, which is what the reference server does.

**[P] Recommendation:**
- Build an **Expo adapter as a protocol-conformant server endpoint** (an "Expo Updates v1 facade" over our universal release model), not a custom client SDK.
- Implement the `A-IM: bsdiff` extension to the client's observed behaviour.
- Treat Expo's unspecified headers as a compatibility risk. Pin tested expo-updates versions in CI conformance tests.

---

## 5. Native Android (Kotlin/Java)

**Key question: can Kotlin functionality be updated without a new APK/AAB?**
- Not by downloading DEX, JAR or `.so` from your own server for a Play-distributed app. That is prohibited (§9.1).
- New *code* can be delivered after install **only through Play**: Play Feature Delivery (on-demand or conditional modules). Those modules are built into the same app bundle, and per the docs signing configuration and versionCode come from the base module ([V] [Feature Delivery](https://developer.android.com/guide/playcore/feature-delivery)). **[A]** In practice, adding or changing a feature module still means uploading a new AAB/versionCode to Play. It just installs lazily.
- **[V] In-app updates** (flexible or immediate) only *prompt* a Play update (Android 5.0+) ([doc](https://developer.android.com/guide/playcore/in-app-updates)).
- **[V] Android 14+ (targetSdk 34):** "all dynamically-loaded files must be marked as read-only. Otherwise, the system throws an exception" ([behavior changes](https://developer.android.com/about/versions/14/behavior-changes-14)).
- **[V]** The Android security guidance says "Many forms of dynamic code loading, especially those that use remote sources, violate Google Play policies" ([dynamic code loading](https://developer.android.com/privacy-and-security/risks/dynamic-code-loading)).
- **Permitted OTA surface [V/A]:**
  - remote config;
  - server-driven UI rendered by already-shipped native components;
  - downloadable content and resources treated as data;
  - WebView/JS. The Play policy exception covers code "that runs in a virtual machine or an interpreter where either provides indirect access to Android APIs".
- **[P] Adapter scope:** "content/config/SDUI/interpreted-bundle" updates only. No DEX/so OTA for Play builds.

## 6. Native iOS (Swift/ObjC)

- **[V]** DPLA 3.3.1(B): "an Application may not download or install executable code. Interpreted code may be downloaded to an Application but only so long as such code: (a) does not change the primary purpose…, (b) does not bypass signing, sandbox, or other security features of the OS; and (c) … does not create a store or storefront for other Applications."
- **[V]** Guideline 2.5.2 forbids downloading code "which introduces or changes features or functionality of the app".
- **[A] Practical reading:** the industry has long treated JS bundles interpreted by JavaScriptCore/Hermes, and web content, as acceptable within 3.3.1(B) when the app's purpose is unchanged. Guideline 2.5.2's wording is stricter. Apple has not published an explicit carve-out for RN-style OTA. This stays a review risk, not a guarantee.
- **Swift functionality cannot change OTA.** Only data-driven behaviour (remote config, SDUI with shipped components, downloadable content, interpreted JS) can. iOS code-signing enforcement makes native-code download technically and contractually off-limits.
- **[V]** Guideline 4.2.3(ii): "If your app needs to download additional resources in order to function on initial launch, disclose the size of the download and prompt users before doing so."
- **[P] Adapter scope:** the same as Android, and declare it in review notes (Guideline 2.3.1(a)).

## 7. Other frameworks

### 7.1 Nitro Modules [V]
- Nitro is "statically compiled bindings to JSI". Nitrogen generates C++/Swift/Kotlin from TypeScript specs. V1 "requires React Native 0.88 or newer with the New Architecture" and is in alpha ([README](https://github.com/margelo/nitro/blob/970d7d4643acd7822a639aec907b1b52be48229a/README.md)).
- **No separate OTA adapter is needed.** JS changes ride on the RN/Expo bundle.
- **[P]** The runtime fingerprint must include Nitrogen-generated sources and native implementations, so that a spec change forces a new runtime version. **[A]** Expo's `fingerprint` policy hashes the native directories, which should cover this. Validate in POC.

### 7.2 Expo Exact [V]
- It is the real repo [expo/exact](https://github.com/expo/exact): "Agent Native, Rust based, high performance way to build apps on web, iOS, macOS, Android, Linux". Created 2026-11-02, MIT, 6.4k stars on the research date.
- The README says "**Instant iteration and OTA updates.** Contract edits apply live… and ship over the air" and "TypeScript… compiled to `.ibc` on `ibex3` on mobile for fast reloads and OTA updates".
- The source has a dedicated delivery crate: "Signed release verification and optional local delivery". It uses `RingEd25519Verifier`, SHA-256 blob digests, `CrashMarker`, `RollbackEvent`, and schema "evolution" checks (`check_beta_ota_evolution` → `RollbackSafe`) ([delivery/src/lib.rs](https://github.com/expo/exact/blob/4d57621194a3330593db1aa6d5f3d1d188d99b8d/delivery/src/lib.rs), [prepare.rs](https://github.com/expo/exact/blob/4d57621194a3330593db1aa6d5f3d1d188d99b8d/delivery/src/prepare.rs)).
- There is also an `sdui/` tree. The project is pre-1.0 with no API stability ([A], per press coverage, e.g. [alphasignal](https://alphasignal.ai/news/expo-s-exact-compiles-one-ui-across-web-ios-macos-and-linux)).
- **[P]** Do not support it now. Track it. If it stabilises, an adapter would map onto its own signed delivery format rather than expo-updates.

### 7.3 Lynx [V]
- Lynx renders from a **template bundle**. iOS `LynxView` exposes `loadTemplate:withURL:`, `loadTemplateFromURL:`, `loadTemplateBundle:` and `updateData…` ([LynxView.h](https://github.com/lynx-family/lynx/blob/1edcfc971b1385fcb066e95ac346f8d7029f40c5/platform/darwin/ios/lynx/public/LynxView.h)). Android has `TemplateBundle.fromTemplate(byte[]…)` ([TemplateBundle.java](https://github.com/lynx-family/lynx/blob/1edcfc971b1385fcb066e95ac346f8d7029f40c5/platform/android/lynx_android/src/main/java/com/lynx/tasm/TemplateBundle.java)). Loading is pluggable through `LynxTemplateProvider loadTemplateWithUrl:onComplete:` ([LynxTemplateProvider.h](https://github.com/lynx-family/lynx/blob/1edcfc971b1385fcb066e95ac346f8d7029f40c5/platform/darwin/common/lynx/public/LynxTemplateProvider.h)).
- Lynx docs say the main thread "uses PrimJS as the runtime engine", built "on top of QuickJS" ([lynxjs.org](https://lynxjs.org/guide/scripting-runtime/main-thread-runtime.html)). `third_party/quickjs` and a NAPI/PrimJS bridge exist in the tree.
- **An independent Lynx OTA adapter is technically straightforward.** Download the bundle, verify it, and hand the bytes to `TemplateBundle`/`loadTemplate`. Native modules, element registrations and engine versions form the runtime-compatibility key.
- **[A]** The template bundle format and engine-version compatibility rules are not formally documented. A POC must determine what invalidates a bundle across Lynx SDK versions.

### 7.4 Capacitor / Ionic [V]
- Appflow: "The Live Updates feature only works on binary compatible changes (HTML, CSS, and JS)". Native changes require resubmitting "a new native binary build to the app stores" ([Appflow](https://ionic.io/docs/appflow/deploy/intro)).
- Capawesome Cloud offers channels, rollback and bundle signing ([Capawesome](https://capawesome.io/docs/cloud/live-updates/)).
- `capacitorjs.com/docs/guides/live-updates` returned 404 on the research date.
- **[A]** Ionic Appflow's commercial status (wind-down announcements) is unverified here. It belongs to the competitor document.
- **Feasibility is high:** swap the web directory served by Capacitor's local server.

### 7.5 NativeScript [A]
- A CodePush-derived `nativescript-app-sync` plugin and server exist. The upstream looks stale, and there is a NativeScript 8.9 community fork tested on iOS only ([npm](https://www.npmjs.com/package/nativescript-app-sync)). Demand is low.

### 7.6 Flutter and Shorebird (technical only) [V]
- "On iOS, Shorebird runs a patch's changed code in an interpreter."
- Patchable: "any Dart code, including pure Dart packages", and on Flutter ≥ 3.50.2, `pubspec.yaml` assets (≤ 100 MB per patch).
- Not patchable: native code, native resources, new font families and Flutter version changes "need a new store release".
- "Code Push is a hosted service only". Using the CLI or engine with your own backend "isn't supported" ([FAQ](https://docs.shorebird.dev/code-push/faq/)).
- **[P]** Supporting Flutter would mean building our own modified engine/interpreter. That is a very large effort, so classify it as **future / likely infeasible for v1**. Partnering is the alternative.

---

## 8. Ranking

Scores are 1–5 (5 = best). Complexity is inverted: 5 means simplest. Demand is **[A]**: a qualitative estimate from ecosystem size and existing tooling, not measured data.

| Rank | Target | Feasibility | Demand [A] | Complexity (5 = simple) | Value | Notes |
|---|---|---|---|---|---|---|
| 1 | **Expo** (protocol facade) | 5 | 5 | 4 | 5 | Stock client, spec'd protocol, no SDK to maintain |
| 2 | **React Native bare** (own SDK, or expo-updates in bare mode) | 5 | 5 | 3 | 5 | Could reuse the Expo protocol client in bare RN, which removes a custom SDK |
| 3 | **Capacitor/Ionic** | 5 | 3 | 4 | 3 | Web dir swap. Crowded market. |
| 4 | **Lynx** | 4 | 2 (growing) [A] | 3 | 4 | Little competition. Bundle compat rules unknown. |
| 5 | **Native Android/iOS config, content and SDUI** | 5 | 3 | 3 | 3 | Not "code" OTA. Overlaps with remote-config products. |
| 6 | Nitro | n/a (covered by RN) | — | — | — | Fingerprint only |
| 7 | NativeScript | 3 | 1 | 3 | 1 | Niche |
| 8 | Expo Exact | 2 (pre-1.0) | 1 now | ? | 2 | Has its own OTA. Watch. |
| 9 | Flutter | 1 (needs engine fork) | 4 | 1 | 4 | Shorebird lock-in. Very high effort. |

---

## 9. Platform policy (A7)

### 9.1 Quoted primary texts [V]

**Apple — App Store Review Guideline 2.5.2** ([guidelines](https://developer.apple.com/app-store/review/guidelines/)):
> "Apps should be self-contained in their bundles, and may not read or write data outside the designated container area, nor may they download, install, or execute code which introduces or changes features or functionality of the app, including other apps. Educational apps designed to teach, develop, or allow students to test executable code may, in limited circumstances, download code provided that such code is not used for other purposes…"

**Apple — Guideline 4.7** (mini apps, games, plug-ins):
> "Apps may offer certain software that is not embedded in the binary, specifically HTML5 and JavaScript mini apps and mini games, streaming games, chatbots, and plug-ins… You are responsible for all such software offered in your app…"

4.7.2: "Your app may not extend or expose native platform APIs or technologies to the software without prior permission from Apple."

**Apple — Guideline 2.5.19:**
> "Don't include any hidden, dormant, or undocumented features in your app…"

**Apple — Guideline 2.3.1(a):**
> "All new features, functionality, and product changes must be described with specificity in the Notes for Review section of App Store Connect…"

**Apple — DPLA §3.3.1(B) "Executable Code"** ([agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/), page shows "last updated November 18, 2026"):
> "Except as set forth in the next paragraph, an Application may not download or install executable code. Interpreted code may be downloaded to an Application but only so long as such code: (a) does not change the primary purpose of the Application by providing features or functionality that are inconsistent with the intended and advertised purpose of the Application (b) does not bypass signing, sandbox, or other security features of the OS; and (c) for Applications distributed on the App Store, does not create a store or storefront for other Applications."

**Google Play — Device and Network Abuse** ([policy](https://support.google.com/googleplay/android-developer/answer/16273414)):
> "An app distributed via Google Play may not modify, replace, or update itself using any method other than Google Play's update mechanism. Likewise, an app may not download executable code (such as dex, JAR, .so files) from a source other than Google Play. This restriction does not apply to code that runs in a virtual machine or an interpreter where either provides indirect access to Android APIs (such as JavaScript in a webview or browser). Apps or third-party code, like SDKs, with interpreted languages (JavaScript, Python, Lua, etc.) loaded at run time (for example, not packaged with the app) must not allow potential violations of Google Play policies."

**Android 14 safer DCL** ([doc](https://developer.android.com/about/versions/14/behavior-changes-14)):
> "If your app targets Android 14 (API level 34) or higher and uses Dynamic Code Loading (DCL), all dynamically-loaded files must be marked as read-only. Otherwise, the system throws an exception."

**Apple privacy manifest / required-reason APIs** ([doc](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)):
> "Starting May 1, 2024, apps that don't describe their use of required reason API in their privacy manifest file aren't accepted by App Store Connect."

Example declaration from expo-updates: `NSPrivacyAccessedAPICategoryUserDefaults` with reason `CA92.1` ([source](https://github.com/expo/expo/blob/aaca462b82539da942cc68627884d46e518a9814/packages/expo-updates/ios/PrivacyInfo.xcprivacy)).

**Google Play Data safety** ([doc](https://support.google.com/googleplay/android-developer/answer/10787469)):
- "All developers that have an app published on Google Play must complete the Data safety form"
- the form includes "data collected and handled through any third-party libraries or SDKs"
- "'Collect' means transmitting data from your app off a user's device."

**Apple Developer Enterprise Program** ([program](https://developer.apple.com/programs/enterprise/)):
- "only for the internal use and distribution of proprietary apps in specific use cases that are not adequately addressed with public apps on the App Store, custom apps through Apple Business or Ad Hoc distribution, or beta testing through TestFlight"
- requires "100 or more employees".

### 9.2 Permitted / restricted / prohibited matrix

| Update type | Apple App Store | Google Play | Enterprise / in-house iOS | Android sideload / non-Play |
|---|---|---|---|---|
| **(1) OTA JS / interpreted code** (RN/Expo bundles, Hermes bytecode, Lynx templates, web layer) | **Restricted.** Allowed under DPLA 3.3.1(B) when it doesn't change primary purpose, bypass OS security or create a storefront. Guideline 2.5.2 wording is stricter, so this remains a review risk [A]. Must also follow 4.7 if presented as mini apps. | **Restricted.** Explicitly exempted for VM/interpreter code, but "must not allow potential violations of Google Play policies". | **Restricted.** The DPLA/Enterprise agreement still applies [A]. Distribution limited to employees. | Policy not applicable. Security obligations remain [A]. |
| **(2) Server-driven UI** (data rendered by shipped native components) | **Permitted** [A]. It is data, not code. Still subject to 2.3.1 disclosure, 2.5.19 (no hidden features), and the content rules. | **Permitted** [A] | Permitted | Permitted |
| **(3) Remote config / feature flags** | **Permitted**, but toggling dormant features is restricted. 2.5.19 forbids "hidden, dormant, or undocumented features", so flags must gate reviewed and disclosed functionality [V quote, A interpretation]. | **Permitted** [A] | Permitted | Permitted |
| **(4) Downloadable content / assets** (images, fonts, ML models as data, levels) | **Permitted**, with 4.2.3(ii) disclosure if needed at first launch [V] | **Permitted** (Play Asset Delivery is optional) [A] | Permitted | Permitted |
| **(5) Native binary / executable code** (Swift/ObjC, DEX/JAR/.so, dylibs) | **Prohibited.** DPLA 3.3.1(B) and Guideline 2.5.2 [V] | **Prohibited** outside Play's update mechanism. Play Feature Delivery is the only sanctioned path [V]. | **Prohibited** [A]. OS code signing blocks unsigned code anyway. | **Not store-policy-bound**. Android 14 read-only DCL rule plus signing best practice apply [V]. We still won't offer it [P]. |

**[P] Product rules:**
1. Never ship a native-code OTA path.
2. The SDK refuses to load anything except interpreted bundles and assets that are signed and match a runtime ID.
3. Provide a reviewer-notes template (2.3.1) and an SDK privacy manifest plus Data-safety guidance (device ID / crash data, as expo-updates declares).
4. Remote-config documentation must warn against shipping dormant features (2.5.19).
5. Lynx/mini-app style use triggers Guideline 4.7 obligations (index, filtering, no native API exposure without permission).

---

## 10. Unresolved questions

1. **Apple's current stance on RN-style OTA.** Is there any 2026 written statement reconciling Guideline 2.5.2 with DPLA 3.3.1(B)? I found none. Needs legal review.
2. **Delta production-readiness on iOS.** Does the open-source `URL(string:)` path actually load? Zepto likely runs an internal fork. Needs a device test (POC 1).
3. **Hermes `-base-bytecode`.** How large are the patch-size gains in practice, and how does it behave across Hermes/RN upgrades (the bytecode version changes)? Needs measurement.
4. **Expo extension stability.** Will the bsdiff/`A-IM` and `Expo-*` headers become part of the spec, and how stable are they across SDK versions? Ask Expo and maintain conformance tests.
5. **Lynx compatibility.** What exactly makes a Lynx template bundle incompatible (engine version, PrimJS bytecode version, native module set)? No official doc found.
6. **Play Feature Delivery.** Can an on-demand module be added or updated without a new versionCode? My reading says no [A]. Confirm with Play docs on module versioning.
7. **Ionic Appflow status and Capacitor's official live-update guidance** (the doc page 404s). Defer to the competitor document.
8. **Expo Exact's OTA protocol.** Does it intend to be hostable by third parties? Its `delivery/` crate suggests a self-contained format. Revisit at 1.0.
9. **Privacy-manifest reason codes for our SDK** (`UserDefaults` CA92.1, file timestamp). Confirm against Apple's per-category pages; the JSON I fetched did not list the codes.
10. **NativeScript AppSync.** Maintenance status not confirmed from primary GitHub data (API rate-limited during research).
