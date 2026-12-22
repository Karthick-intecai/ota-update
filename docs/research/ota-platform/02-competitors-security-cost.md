# 02 — Competitors, Security & Threat Model, Infrastructure Options, Scale & Cost

**Research date:** 2026-12-22. All prices and repository states are as of this date.
**Scope (from [00-brief.md](./00-brief.md)):** A2 (OTA competitors), A6 (security and threat model), A10 (scale and cost), and the stack-options part of A8. The data model and ER diagram are left to the synthesis step. Framework internals, store policy and observability are covered elsewhere.
**Method:** I read official docs, pricing pages and specs, and cloned SDK, server and CLI source (`--depth 1`, read-only, no scripts run). AWS prices come from the official AWS Price List API files and the metered-unit maps behind aws.amazon.com pricing pages. GitHub issue data comes from the public REST search API, because `gh` was not installed in this environment.

### Labels used throughout

| Label | Meaning |
|---|---|
| **[V]** | Verified fact, with the primary-source URL or source file next to it |
| **[A]** | Assumption: a modelling input or an inference not stated by a primary source |
| **[P]** | Proposed design: our recommendation, not a fact |

### Source snapshots (cloned repos)

| Repo | HEAD | Last commit | Notes |
|---|---|---|---|
| microsoft/code-push-server | `ff1d84c` | 2025-05-20 | archived, MIT |
| microsoft/react-native-code-push | `50a7ed5` | 2025-05-20 | archived, MIT text in LICENSE.md, v9.0.1 |
| gronxb/hot-updater | `911505d` | 2026-12-19 | `hot-updater` v1.2.9 |
| Cap-go/capacitor-updater | `e7e5f7b` | 2026-12-21 | v9.1.7, MPL-2.0 |
| shorebirdtech/updater | `c279ccf` | 2026-12-21 | MIT OR Apache-2.0 |
| expo/expo (expo-updates) | `aaca462b` | 2026-12-22 | expo-updates v59.0.2, MIT |
| zepto-labs/delta-server, delta-cli, react-native-delta | `3d11000` / `1ae2a1b` / `d17e6bd` | 2026-07-01 | MIT, research reference only |

---

## 1. Executive summary (this document)

1. **[V]** Microsoft retired App Center, including CodePush, on **March 31, 2025**. It archived `microsoft/code-push-server` (MIT) and `microsoft/react-native-code-push` on 2025-05-20 ([MS Learn](https://learn.microsoft.com/en-us/appcenter/retirement); [repo](https://github.com/microsoft/code-push-server)). The CodePush wire protocol now lives on in community and vendor services: Bitrise, Revopush, Codemagic, Appcircle and others.
2. **[V]** Ionic stopped selling Appflow, including Live Updates, to new customers. Existing users keep access through **December 31, 2027** ([Ionic blog, 2025-02-11](https://ionic.io/blog/important-announcement-the-future-of-ionics-commercial-products)).
3. **[V]** Every serious competitor serves **one framework family**: Expo/RN, Flutter (Shorebird) or Capacitor (Capgo, Capawesome). hot-updater has started publishing a "mobile framework adapter" contract, but its shipped SDK is React Native only ([docs](https://hot-updater.dev/docs/get-started/introduction); `docs/content/docs/(latest)/adapters/mobile-framework.mdx`). **[A]** No vendor today offers one control plane across RN, Expo, Capacitor, Flutter and native content updates. That is the main gap.
4. **[V]** Signing is converging on **RSA-SHA256** (Expo `rsa-v1_5-sha256`, CodePush JWT RS256, Shorebird RSASSA-PKCS1-v1_5 SHA-256, hot-updater RSA-SHA256). Zepto Delta uses **MD5 only and no signatures** (source: `delta-cli/src/utils/FileUtils.ts`, `react-native-delta/android/.../DeltaUtils.kt`). Nobody publicly implements TUF-style freshness (freeze) or anti-rollback protection.
5. **[V]** Bundle diffing with **bsdiff** is now mainstream. Expo added it in SDK 55 (beta, Expo claims about 75% smaller downloads), Bitrise reports 33–90% savings, and hot-updater and Delta also use bsdiff ([Expo](https://docs.expo.dev/eas-update/bundle-diffing/); [Bitrise](https://bitrise.io/blog/post/up-to-90-smaller-updates-secured-and-free-whats-new-in-bitrise-codepush)).
6. **[A]/[V]** In the cost model, **CDN egress is the dominant variable cost**. At 10M devices it is about $7.5K/month on CloudFront pay-as-you-go with full bundles, against about $2.2K/month of core compute and database. Delta patching cuts egress by **about 67%** under our assumptions. Moving from CloudFront PAYG to Bunny Volume or Cloudflare R2 cuts it by another 10–20x (§6).
7. **[P]** Recommended stack: a TypeScript **modular monolith** (NestJS on the Fastify adapter) with separately deployable device-API and worker processes, plus **PostgreSQL** (with RLS as defence in depth), **Valkey** with **BullMQ** for jobs, **S3-compatible storage** behind a storage port, and a **pluggable CDN** (CloudFront or Bunny or Cloudflare). Signing should follow a TUF-inspired hierarchy: an offline threshold root, per-app release keys (tenant-held or KMS-held), short-lived online timestamp signatures, and monotonic release sequence numbers.

---

## 2. Competitor landscape (A2)

### 2.1 Comparison matrix

Legend: ✔ = verified supported · ✘ = verified not supported · ? = could not verify from primary sources · "(src)" = verified in source code.

| | **MS CodePush (OSS server)** | **Bitrise CodePush** | **Revopush** | **Codemagic (CodePush host / Patch)** | **Expo EAS Update** | **Shorebird** | **Ionic Appflow Live Updates** | **Capgo** | **Capawesome Cloud** | **hot-updater** | **Stallion** | **Zepto Delta** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Frameworks | RN (Cordova SDK historically) | RN incl. New Arch + Expo [V](https://docs.bitrise.io/en/release-management/codepush.html) | RN + Expo [V](https://docs.revopush.org/) | RN (0.73+; New Arch 0.76+) [V/A, search-surfaced docs](https://patch.codemagic.io/docs/faq) | Expo / RN with expo-updates | Flutter (Dart + assets) [V](https://docs.shorebird.dev/code-push/faq/) | Capacitor/Cordova | Capacitor [V](https://github.com/Cap-go/capacitor-updater) | Capacitor (+Cordova per vendor) | RN (CLI, Expo, Rock) [V](https://hot-updater.dev/docs/get-started/introduction) | RN | RN |
| Update unit | zipped JS bundle + assets | same | same | same | manifest + content-addressed assets | Dart AOT diff; iOS runs changed code in interpreter [V](https://docs.shorebird.dev/code-push/faq/) | web assets | web assets zip | web assets | JS/Hermes bundle | JS bundle | bsdiff patch over embedded bundle (src) |
| Delta / diff | file-level zip diff on server (src: `package-diffing.ts`) | file-level, opt-in binary diff [V](https://bitrise.io/blog/post/up-to-90-smaller-updates-secured-and-free-whats-new-in-bitrise-codepush) | ? | ? | bsdiff (beta, SDK 55+) [V](https://docs.expo.dev/eas-update/bundle-diffing/) | patch = diff vs release [V](https://docs.shorebird.dev/code-push/faq/) | ? | ? | ✔ [V](https://capawesome.io/cloud/pricing/) | bsdiff on Hermes bytecode (src: `packages/bsdiff`) | "patch updates" [V](https://www.stalliontech.io/pricing) | bsdiff (src: `bsdiff-node`) |
| Signing | JWT RS256 over SHA-256 content hash (src) | ✔ `--private-key-path` [V](https://bitrise.io/blog/post/up-to-90-smaller-updates-secured-and-free-whats-new-in-bitrise-codepush) | ? | ✔ (hosted CodePush docs) | `rsa-v1_5-sha256` + X.509 cert, Production/Enterprise plans only [V](https://docs.expo.dev/eas-update/code-signing/) | RSA, managed KMS key by default [V](https://docs.shorebird.dev/code-push/guides/patch-signing/) | ? | RSA-wrapped session key + signed SHA-256 checksum (src) | ✔ [V](https://capawesome.io/cloud/pricing/) | RSA-SHA256, local PEM / AWS KMS / GCP KMS (src docs) | ✔ (CLI ≥2.1.0, SDK ≥2.3.0) [V](https://learn.stalliontech.io/docs/bundle-signing) | ✘ MD5 only (src) |
| Staged rollout | % by `hash(clientId+label)%100` (src: `rollout-selector.ts`) | ✔ | ? | ✔ | ✔ | ✔ % rollouts, all plans [V](https://shorebird.dev/pricing) | ✔ | ✔ | ? | ✔ cohorts | ✔ | client-supplied bucket 0–100 (src README) |
| Rollback | ✔ | ✔ | ? | ✔ | ✔ (republish / embedded) | ✔ all plans [V](https://shorebird.dev/pricing) | ✔ | ✔ | ? | ✔ incl. crash rollback | ✔ | `DISABLED` triggers client rollback (src README) |
| Self-host | ✔ (Azure-centric) | ✘ | Enterprise "own provider" [V](https://revopush.org/pricing) | Patch: self-hosted option (search-surfaced) | protocol is open: custom server possible; EAS itself hosted | ✘ not on any plan [V](https://docs.shorebird.dev/code-push/faq/) | ✘ | ✔ backend AGPL-3.0 ([Cap-go/capgo](https://github.com/Cap-go/capgo)) | ? | ✔ (that is the product) | On-Premise plan [V](https://www.stalliontech.io/pricing) | ✔ AWS SAM (Lambda + DynamoDB + S3 + CloudFront) (src `template.yaml`) |
| License | MIT, archived | SDK fork (bitrise-io/react-native-code-push) | SDK fork | SDK fork | expo-updates MIT; service proprietary | updater MIT/Apache-2.0; service proprietary | proprietary | plugin MPL-2.0; backend AGPL-3.0 | proprietary | MIT, plus a hosted-service attribution condition on `@hot-updater/server` and `console` (src `TRADEMARK.md`) | SDK MIT | MIT |
| Pricing basis | infra only | MAU tiers | MAU tiers + egress | per 100K MAU | MAU + bandwidth | patch installs | n/a (no new sales) | MAU tiers, bandwidth unbilled | MAU | infra only | MAU tiers + bandwidth | infra only |

### 2.2 Published pricing (as of 2026-12-22)

| Vendor | Free tier | Paid tiers (verbatim numbers) | Source |
|---|---|---|---|
| **Expo EAS Update** | 1,000 MAU, 100 GiB | Starter $19/mo (3,000 MAU); Production $199/mo (50,000 MAU, 1 TiB); +$0.005/MAU (up to 200K); Enterprise custom, $0.00208333/MAU for first 1M, 40 TiB; bandwidth overage $0.10/GiB; each MAU above included adds 40 MiB of quota | [V](https://expo.dev/pricing) |
| **Shorebird** | Hobby: 5,000 patch installs | Pro $20/mo (25K installs); Business $400/mo (500K installs); overage $0.002/install; Enterprise custom | [V](https://shorebird.dev/pricing) |
| **Bitrise CodePush** | Basic: 100K MAU, 5,000 GiB, 5 GiB storage | Pro 250K $294; 500K $572; 1M $1,111; 2M $2,156; 3M $3,139; 5M $5,072 | [V](https://docs.bitrise.io/en/release-management/codepush.html) |
| **Revopush** | 1K MAU, 10 GB | Startup $25 (50K, 100 GB); Growing $100 (300K, 1 TB); Business $250 (500K, 2 TB); Professional $500 (1M, 5 TB); overage $0.03/GB, $1/1K users | [V](https://revopush.org/pricing) |
| **Codemagic Patch** | up to 100K MAU | $99/month per extra 100K MAU block | [V](https://docs.codemagic.io/billing/pricing/) |
| **Capgo** | — (PAYG $5 credits) | Solo $14 (2K MAU); Maker $39 (10K); Team $99 (100K); Enterprise $249+ (1M+), monthly billing; "Bandwidth is never billed or limited" | [V](https://capgo.app/pricing/) |
| **Capawesome Cloud** | — | Standard $19/mo, Advanced $199/mo, 10K MAU incl., +$1/1K MAU, data transfer "unlimited" (fair use) | [V](https://capawesome.io/cloud/pricing/) |
| **Stallion** | 10K MAU, 50 GB | Pro $64/mo (100K, 2 TB); Enterprise custom (1M+, 30 TB) | [V](https://www.stalliontech.io/pricing) |
| **hot-updater / code-push-server / Delta** | OSS | own infra cost only | repos |

**Price at 1M MAU** (inputs from §6: 3.6 downloads per device per month, 3 MB full bundle). Vendor prices are **[V]**, the arithmetic is **[A]**:

| Vendor | Calculation | ≈ $/month |
|---|---|---|
| Expo Enterprise | 1,000,000 × $0.00208333; 10.9 TB fits within 40 TiB | **$2,083** |
| Bitrise Pro 1M | table price | **$1,111** |
| Codemagic Patch | 9 blocks above the free 100K × $99 | **$891** |
| Capawesome Standard | $19 + 990 × $1 | **$1,009** |
| Revopush Professional | $500 + (10,890 − 5,000 GB) × $0.03 with full bundles; $500 with delta | **$677 / $500** |
| Capgo Enterprise | "$249+" for 1M+ | **≥ $249** |
| Shorebird Business | $400 + (3.6M − 0.5M) installs × $0.002 | **$6,600** |
| **Our own infra (§6)** | $695 core + CloudFront PAYG delta $221 + requests $87; with Bunny Volume: $695 + $18 | **≈ $1,003 / ≈ $713** |

**[A]** Takeaway: per-MAU pricing has compressed to about $0.0005–$0.002 per MAU at 1M scale. A new entrant cannot win on price alone. It needs universality, security and release-health features (see §2.5).

### 2.3 Per-competitor notes

#### Microsoft CodePush and code-push-server
- **[V]** App Center was retired on 2025-03-31. Analytics and Diagnostics are extended to the end of March 2027. For CodePush, Microsoft points to the standalone server repo ([MS Learn](https://learn.microsoft.com/en-us/appcenter/retirement)).
- **[V]** The server README says the repo is archived and that Microsoft "will not provide support services for it" ([README](https://github.com/microsoft/code-push-server)). The server depends on `@azure/storage-blob`, `@azure/data-tables`, `@azure/keyvault-secrets`, `passport-azure-ad` and `redis@2.4.2` (src `api/package.json`), so it is Azure-coupled.
- **[V] Rollout:** `isSelectedForRollout` hashes `clientId + "-" + releaseTag` with a 32-bit Java-style string hash, then checks `abs(hash) % 100 < rollout` (src `api/script/utils/rollout-selector.ts`). The bucketing is deterministic and sticky per release.
- **[V] Diffing:** the server builds a zip of changed and new files per previous package hash (src `api/script/utils/package-diffing.ts`). This is a file-level diff, not a binary diff.
- **[V] Signing:** the CLI puts the bundle's content hash into a JWT signed with the developer's private key, and the plugin verifies it with the public key shipped in the app ([announcement](https://microsoft.github.io/code-push/articles/CodeSigningAnnouncement.html)). iOS source verifies with `RS256` and compares the `contentHash` claim with a SHA-256 of the update folder (src `ios/CodePush/CodePushUpdateUtils.m` lines 101–104, 325, 366–373).
- **[V] Limitations seen in issues:** "React Native 0.74 (Bridgeless) Support" ([#2696](https://github.com/microsoft/react-native-code-push/issues/2696)) and a retirement discussion ([#2675](https://github.com/microsoft/react-native-code-push/issues/2675)). The SDK is archived, so New Architecture fixes now live in forks: Bitrise, Revopush, Codemagic.

#### Community CodePush-compatible services
- **Bitrise CodePush. [V]** Hosted inside Release Management, with its own SDK fork "supports React Native New Architecture and Expo". Billing counts MAU, data transfer and storage ([docs](https://docs.bitrise.io/en/release-management/codepush.html)). Delta updates are on by default, code signing is free on every plan, and the free tier is 100K MAU with 5 TB ([blog, 2026-08-25, updated 2026-10-19](https://bitrise.io/blog/post/up-to-90-smaller-updates-secured-and-free-whats-new-in-bitrise-codepush)). **[A]** This sets an aggressive free tier for the market.
- **Revopush. [V]** "Fully compatible with the existing CodePush SDK", Expo SDK integration ([docs](https://docs.revopush.org/)), Enterprise deploys on AWS, GCP or your own provider ([pricing](https://revopush.org/pricing)). Diff and signing were not documented on the pages I fetched (?).
- **Codemagic. [V]** Patch is free to 100K MAU, then $99 per 100K ([pricing](https://docs.codemagic.io/billing/pricing/)). **[A]** Per search-surfaced Codemagic docs, Patch keeps the CodePush apps/deployments/`sync()` model and adds native fingerprinting ([migration guide](https://patch.codemagic.io/docs/migration/migrating-from-codepush)). I did not fetch these pages directly.
- **Appcircle CodePush. [V]** Supports signing with RSA-4096 or ECC P-256 keys. The public key goes in `CodePushPublicKey` in Info.plist / strings.xml ([docs](https://docs.appcircle.io/code-push/code-push-code-signing)).

#### Expo EAS Update
- **[V] Pricing:** see table. Code signing is "only available to accounts on the Production or Enterprise plans" ([docs](https://docs.expo.dev/eas-update/code-signing/)).
- **[V] Signing:** `codesigning:generate` creates a key and an X.509 certificate. Metadata has `keyid` and `alg: rsa-v1_5-sha256`. Rotation means a new runtime version, "since the certificate is part of the runtime" ([docs](https://docs.expo.dev/eas-update/code-signing/)). In source, the only enum value is `RSA_SHA256("rsa-v1_5-sha256")`. Verification uses `Signature.getInstance("SHA256withRSA")` over a structured `expo-signature` header with a `keyid` lookup (src `expo-updates/android/.../codesigning/CodeSigningAlgorithm.kt`, `CodeSigningConfiguration.kt:52,80,99`). Each asset is verified with SHA-256 as it is written (src `loader/LoaderFiles.kt:54,75`).
- **[V] Diffing:** bsdiff patches (SDK 55+). A patch is precomputed only against the second-newest update on the channel, and the server falls back to the full bundle when the patch isn't meaningfully smaller ([docs](https://docs.expo.dev/eas-update/bundle-diffing/)).
- **[A]** Gap: rotating a key requires a new binary, and signing is paywalled.

#### Shorebird (Flutter)
- **[V]** It patches Dart code and `pubspec.yaml` assets (Flutter ≥ 3.50.2, ≤ 100 MB). It cannot patch native code, native resources or the Flutter version. On iOS, changed code runs in Shorebird's interpreter. There is no self-hosting on any plan ([FAQ](https://docs.shorebird.dev/code-push/faq/)).
- **[V] Signing:** by default a managed RSA key lives in Google Cloud KMS (3072-bit for keys created from 2026-12-03, 2048-bit before), and "a patch to a managed release is never published unsigned". Self-managed keys are 2048–8192-bit RSA, supplied via `--public-key-cmd` / `--sign-cmd` for HSMs. Losing a self-managed key leaves "no way to create a patch" for that release ([guide](https://docs.shorebird.dev/code-push/guides/patch-signing/)). The updater verifies "RSASSA-PKCS1-v1_5 SHA-256" via the engine's BoringSSL (src `library/src/engine_callbacks.rs:268-282`).
- **[V] Enterprise features:** protected tracks with patch approvals, deployment freeze windows, SIEM audit export, SCIM ([pricing](https://shorebird.dev/pricing)).
- **[V] Limitation:** "api.shorebird.dev is not always accessible in all regions of China" ([#2483](https://github.com/shorebirdtech/shorebird/issues/2483)).

#### Ionic Appflow Live Updates
- **[V]** Ionic has "discontinued new customer sales for all Ionic commercial products"; "Appflow users: You'll continue to have access through December 31, 2027". Live Updates functionality is being folded into OutSystems Developer Cloud ([Ionic blog](https://ionic.io/blog/important-announcement-the-future-of-ionics-commercial-products)). **[A]** Capacitor teams will be migrating through 2027, which is a near-term market opportunity.

#### Capgo (Capacitor)
- **[V]** Plugin `@capgo/capacitor-updater` is MPL-2.0. The backend `Cap-go/capgo` (now `capgo.app`) is AGPL-3.0 (GitHub API, 2026-12-22).
- **[V] Crypto (src `android/.../CryptoCipher.java`):** RSA `RSA/ECB/PKCS1Padding` "decrypt with public key" recovers an AES session key. The bundle is AES-CBC. The ciphertext's SHA-256 is checked against a *signed checksum* before decryption (lines 65–93, 175–219). **[A]** This is a signature-like construction (private-key RSA "encryption"), not a standard RSASSA-PSS or PKCS#1 v1.5 signature API. It works, but it is harder to audit than a standard signature.
- **[V]** "Bandwidth is never billed or limited, on any plan" ([pricing](https://capgo.app/pricing/)). **[A]** This puts pressure on any per-GB pricing we might offer for Capacitor.

#### hot-updater (gronxb)
- **[V]** A self-hosted OTA system with pluggable storage and database providers: AWS, Cloudflare, Supabase, Firebase, Azure, Vercel, Neon, Postgres, standalone (src `plugins/`). It has a bsdiff package for "compatible Hermes bytecode" (src `packages/bsdiff/package.json`), signing (RSA ≥2048, SPKI PEM, local PEM or AWS/GCP KMS; `docs/content/docs/v1.0/guides/bundle-signing.mdx`), and signed hashes as `sig:<base64>` (src `packages/hot-updater/src/signedHashUtils.ts`).
- **[V]** It has a "mobile framework adapter" contract: build adapter with `runtime.id`, `nativeBuild.fingerprint` and an opaque `nativeCompatibilityKey` compared exactly (src `docs/content/docs/(latest)/adapters/mobile-framework.mdx`). **[A]** This is the closest OSS precedent to our adapter registry, and it validates the brief's A4 direction.
- **[V] License nuance:** most packages are MIT, but `@hot-updater/server` and `@hot-updater/console` require "Powered by hot-updater" attribution when offered as a hosted service, and the name is trademarked (src `TRADEMARK.md`). **[P]** Do not embed those packages in our SaaS. Study them only.
- **[V] Open issues:** serving several apps from one self-hosted server ([#2028](https://github.com/gronxb/hot-updater/issues/2028)), and brownfield Android apply without killing the screen ([#1971](https://github.com/gronxb/hot-updater/issues/1971)). **[A]** It is not multi-tenant SaaS-ready.

#### Stallion
- **[V]** A managed RN OTA service. SDK `stallion-tech/react-native-stallion` is MIT. Plans run from Free (10K MAU) through On-Premise. Patch updates and SOC 2 report on Enterprise ([pricing](https://www.stalliontech.io/pricing)). Bundle signing needs CLI ≥2.1.0 and SDK ≥2.3.0 ([docs](https://learn.stalliontech.io/docs/bundle-signing)). I did not verify the algorithm (?).

#### Zepto Delta (research reference only; not to be forked or reused)
- **[V]** Infra is AWS SAM: API Gateway, about 9 Lambda functions, one DynamoDB table, S3 with CloudFront OAC (src `delta-server/template.yaml`). The CLI makes bsdiff patches with `bsdiff-node` and hashes them with **MD5** (src `delta-cli/src/utils/BundleManager.ts:7,201-223`, `FileUtils.ts:88-90`). The Android runtime checks `calculateMD5` against the server-provided hash (src `react-native-delta/android/src/main/java/com/delta/DeltaUtils.kt:170-183`). No signature verification was found.
- **[V]** `check_update` takes a client-supplied `bucket` (0–100) and an `iu` "internal user" flag that bypasses rollout % (src `delta-server/README.md` §API). **[A]** That flag is client-controlled, so any client can opt itself into internal releases. It is a targeting-integrity weakness, but not an RCE (remote code execution), because releases are still the tenant's own.

#### Other platforms observed but not fully verified
- **(?)** Pushy (`reactnativecn/react-native-update`) and Codemagic's legacy CodePush page: the GitHub API was rate-limited and I did not verify them. Listed as unresolved.

### 2.4 Signing comparison (security view)

| Platform | Algorithm | What is signed | Key custody | Rotation | Freshness / anti-rollback |
|---|---|---|---|---|---|
| CodePush (MS) | JWT RS256 [V src] | SHA-256 content hash of update folder | developer-held | new binary with new public key | ✘ none found |
| Expo | RSASSA-PKCS1-v1_5 SHA-256 + X.509 cert [V] | manifest via `expo-signature` header; assets SHA-256-checked [V src] | developer-held; EAS never sees key [V] | `keyid` + new runtime version [V] | ✘ not documented |
| Shorebird | RSASSA-PKCS1-v1_5 SHA-256 [V src] | patch (docs examples hash with SHA-256) [V/A] | managed in GCP KMS, non-exportable; or self-managed via sign-cmd [V] | console rotation for managed, applies to next release [V] | ✘ not documented |
| hot-updater | RSA-SHA256, ≥2048 [V src docs] | bundle file hash | local PEM / AWS KMS / GCP KMS [V] | new release with new public key [A] | ✘ not documented |
| Capgo | RSA PKCS#1 "public decrypt" + AES-CBC + SHA-256 checksum [V src] | session key + ciphertext checksum | developer-held | ? | ✘ not documented |
| Zepto Delta | **MD5 only, no signature** [V src] | — | — | — | ✘ |
| **Ours [P]** | Ed25519 (RFC 8032) default, ECDSA P-256 alt, RSA for Expo-protocol compatibility | canonical manifest (artifact SHA-256 digests, sizes, runtime, seq#, expiry) | offline threshold root; per-app release keys tenant-held or KMS; online timestamp key | signed root-chain rotation without a new binary | ✔ monotonic seq# + signed expiry (TUF-style) |

### 2.5 Gaps a universal multi-framework platform could fill

| # | Gap | Evidence | Classification [P] |
|---|---|---|---|
| G1 | One control plane, CLI and dashboard across RN, Expo, Capacitor and Flutter, plus native content/config updates | Every vendor in §2.1 is single-family. hot-updater has an adapter contract but ships RN only | Core differentiator |
| G2 | Key rotation without shipping a new binary | Expo requires a new runtime version [V]; Shorebird rotation applies to the next release [V] | Important V1 |
| G3 | Freshness, freeze and anti-rollback guarantees | None documented by any competitor (§2.4) | Important V1 (cheap to add) |
| G4 | Signing included on every tier | Expo paywalls it [V]; Bitrise makes it free [V] (market moving) | Essential MVP |
| G5 | Multi-tenant self-host / BYO-cloud for enterprises | Shorebird: no self-host [V]; hot-updater: single-tenant (#2028); MS server archived and Azure-bound | Future enterprise |
| G6 | Crash-aware automatic rollout pause, correlated with an observability module | Shorebird and others offer rollback, but the observability correlation (Part B) is unique | Differentiator V1 |
| G7 | Capacitor migration window (Appflow EOL 2027-12-31) | [V] Ionic blog | Business timing |
| G8 | Delta patching from the **embedded** bundle, with automatic full fallback for every framework | Expo uploads embedded bundles only from Expo Build, default from SDK 58 [V]; Delta patches from embedded, RN only | Essential MVP for RN |
| G9 | China and restricted-network delivery (mirrors, multi-CDN) | Shorebird #2483 | Future enterprise |

---

## 3. Security foundations (A6)

### 3.1 Why MD5 (or any bare hash) is not enough

1. **[V] Collision resistance is broken.** RFC 6151: "MD5 is no longer acceptable where collision resistance is required such as digital signatures" ([RFC 6151 §2](https://www.rfc-editor.org/rfc/rfc6151)). NIST retired SHA-1 for the same reason (collision attacks) and wants it "phased out by Dec. 31, 2030", in favour of SHA-2 and SHA-3 ([NIST, 2022-12-15](https://www.nist.gov/news-events/news/2022/12/nist-retires-sha-1-cryptographic-algorithm)).
2. **[A] The more fundamental problem is that a hash is not authentication.** In Delta's design, the expected MD5 comes from the same server, the same API response and the same trust domain as the artifact. Anyone who can swap the artifact (a compromised S3 bucket, CDN, server, CI token or a MITM on misconfigured TLS) can also swap the hash. A hash, even SHA-256, protects only against *accidental corruption*. Authenticity needs a **digital signature** made with a key the attacker doesn't hold, verified against a public key pinned in the binary.
3. **[P]** Rule: use **SHA-256 (or stronger) digests inside a signed manifest**. Never use MD5 or SHA-1 for anything security-relevant. Also hash the **post-patch reconstructed bundle** and compare it with the signed full-bundle digest, because a correct patch file applied to the wrong base yields a corrupt bundle.

### 3.2 Standards applied

| Standard | What we take from it | Source |
|---|---|---|
| **TUF spec v1.0.37** | Roles (root, targets, snapshot, timestamp); threshold signatures; "root role's private keys MUST be kept very secure and thus should be kept offline"; attack classes: rollback, indefinite freeze, mix-and-match, arbitrary installation, endless data, fast-forward, wrong software, malicious mirrors, key compromise | [V](https://theupdateframework.github.io/specification/latest/) |
| **RFC 8032 (EdDSA)** | Ed25519 at "around the 128-bit security level"; 32-byte public keys, 64-byte signatures; "unique random number for each signature is not required"; "more resilient to side-channel attacks"; collision resilience for PureEdDSA; deterministic | [V](https://www.rfc-editor.org/rfc/rfc8032) |
| **FIPS 186-5** | EdDSA (Ed25519) approved: AWS KMS cites "NIST FIPS 186-5, Section 7.6, EdDSA" for `ED25519_SHA_512` | [V](https://docs.aws.amazon.com/kms/latest/developerguide/symm-asymm-choose-key-spec.html) |
| **SLSA v1.0 Build track** | L2: hosted build platform signs provenance; L3: hardened builds, signing secret isolated from user steps. The site notes v1.2 is current | [V](https://slsa.dev/spec/v1.0/levels) |
| **Sigstore** | Keyless signing: ephemeral key, Fulcio short-lived cert bound to OIDC identity, Rekor append-only transparency log | [V](https://docs.sigstore.dev/about/overview/) |
| **RFC 6151 / NIST SHA-1 retirement** | Ban MD5 and SHA-1 | above |

### 3.3 Platform crypto availability (verifier side)

| Primitive | iOS | Android | KMS / HSM |
|---|---|---|---|
| Ed25519 | CryptoKit `Curve25519.Signing`, iOS 13.0+ [V](https://developer.apple.com/documentation/cryptokit/curve25519/signing) | `Signature` "Ed25519" **API 33+** only [V](https://developer.android.com/reference/java/security/Signature) → older devices need a bundled implementation [A] | AWS KMS `ECC_NIST_EDWARDS25519` [V](https://docs.aws.amazon.com/kms/latest/developerguide/symm-asymm-choose-key-spec.html) |
| ECDSA P-256 / SHA-256 | Security framework / CryptoKit P256 [A: not fetched] | `SHA256withECDSA` API 11+ [V](https://developer.android.com/reference/java/security/Signature) | AWS KMS `ECC_NIST_P256` [V]; Android StrongBox supports P-256 [V](https://developer.android.com/privacy-and-security/keystore) |
| RSA PKCS#1 v1.5 / PSS SHA-256 | available | `SHA256withRSA` API 1+, `SHA256withRSA/PSS` API 23+ [V](https://developer.android.com/reference/java/security/Signature) | AWS KMS: "RSASSA-PSS algorithms are preferred" [V](https://docs.aws.amazon.com/kms/latest/developerguide/symm-asymm-choose-key-spec.html) |
| ML-DSA (post-quantum) | ? | ? | AWS KMS ML_DSA_44/65/87 [V] → design `alg` agility now [P] |

**[P] Algorithm decision.** Use **Ed25519** for our own manifest format, because it is deterministic, small and collision-resilient. On Android below API 33, verify with a small, audited, bundled implementation. Use **ECDSA P-256** as a configurable alternative for customers whose compliance policy requires NIST curves with native verification everywhere. Use **RSA-2048+ `rsa-v1_5-sha256`** only in the Expo-protocol adapter, because expo-updates implements nothing else ([V] src). Every signature carries `alg` and `keyid`, so we can migrate later, including to ML-DSA. *Unresolved:* POC should pick and audit the Android <33 Ed25519 implementation and measure binary-size impact.

---

## 4. Threat model (STRIDE) for a multi-tenant OTA SaaS

### 4.1 System and trust boundaries [P]

```mermaid
flowchart LR
  subgraph DEV["Tenant dev / CI (tenant trust zone)"]
    CLI["ota CLI + adapter"]
    CI["CI runner (GitHub Actions etc.)"]
    TK["Tenant release key<br/>(HSM / KMS / sign-cmd)"]
  end
  subgraph CP["Our control plane (platform trust zone)"]
    API["Control API<br/>(authN, RBAC, audit)"]
    W["Workers<br/>(patch gen, validation)"]
    DB[("PostgreSQL<br/>RLS per tenant")]
    Q[("Valkey / BullMQ")]
    TS["Timestamp signer<br/>(KMS, online)"]
    ROOT["Platform root keys<br/>(offline, M-of-N HSM)"]
  end
  subgraph DIST["Distribution (untrusted for integrity)"]
    S3[("Object storage<br/>content-addressed")]
    CDN["CDN edge"]
    DAPI["Device API<br/>/check, /events"]
  end
  subgraph DEVICE["End-user device"]
    SDK["Device engine<br/>(pinned root keys,<br/>seq# store)"]
  end
  CLI -- "OIDC / scoped token, TLS" --> API
  CI -- "OIDC federation (no static secret)" --> API
  TK -. "signs manifest locally" .-> CLI
  API --> DB
  API --> Q --> W --> S3
  W --> DB
  TS -. "signs timestamp/snapshot" .-> DAPI
  ROOT -. "offline ceremony: delegates keys" .-> TS
  S3 --> CDN --> SDK
  SDK -- "check (app key, install id)" --> DAPI
  DAPI --> DB
  SDK -- "telemetry" --> DAPI
  classDef untrusted fill:#fde2e2,stroke:#c00;
  class DIST untrusted;
```

**[P] Core principle:** storage, CDN and the device API are treated as **untrusted for integrity**. A device installs only content whose digest appears in a manifest signed by a key chaining to roots pinned in the binary, that is fresh (unexpired timestamp) and whose sequence number is higher than the last installed one.

### 4.2 Attack tree: "push a malicious update to tenant X's users" [P]

```mermaid
flowchart TD
  G["Goal: malicious JS/assets run on tenant X devices"]
  G --> A1["Steal tenant publish credential<br/>(API token, CI secret)"]
  G --> A2["Tamper artifact in storage/CDN"]
  G --> A3["Compromise our control plane<br/>or an insider"]
  G --> A4["Replay old vulnerable release<br/>(rollback) or freeze"]
  G --> A5["Cross-tenant: publish into X<br/>from tenant Y account"]
  G --> A6["Supply chain: poison our SDK/CLI<br/>npm/Maven/CocoaPods package"]
  A1 --> M1["Blocked if release key is tenant-held<br/>and not in CI; else limited by<br/>OIDC short-lived creds + approval gate"]
  A2 --> M2["Blocked: digest mismatch vs<br/>signed manifest"]
  A3 --> M3["Blocked for tenant-held-key apps;<br/>KMS-managed apps rely on KMS<br/>policy + 2-person approval + audit"]
  A4 --> M4["Blocked: monotonic seq# + signed expiry"]
  A5 --> M5["Blocked: authZ + RLS; and key<br/>mismatch on device"]
  A6 --> M6["Mitigated: SLSA L3 provenance,<br/>npm provenance, 2FA, reproducible builds"]
```

### 4.3 STRIDE table

| # | STRIDE | Threat | Example | Mitigations [P] (with source where it is a standard) |
|---|---|---|---|---|
| T1 | **S**poofing | Compromised CI token publishes a release | Leaked long-lived token in CI logs | OIDC workload federation with short-lived, scoped tokens (no static secrets); tokens scoped to app+env+action; **release signing separate from upload auth** (a token can upload, but cannot produce a valid signature if the key is tenant-held); optional "protected channel" requiring a second approver for prod (Shorebird offers protected tracks with patch approvals [V](https://shorebird.dev/pricing)) |
| T2 | Spoofing | Account takeover of a tenant admin | Phished password | SSO/SAML + enforced MFA (WebAuthn); re-auth for key and channel changes; anomaly alerts on new-device admin login |
| T3 | Spoofing | Device impersonation / telemetry poisoning to trigger false auto-rollbacks or hide crashes | Script floods `/events` with fake failures | Per-app public "ingest key" is *not* a secret, so treat telemetry as untrusted: rate-limit per install-id/IP; minimum sample sizes and outlier rejection before auto-pause; optionally Play Integrity / App Attest for high-value tenants [A: availability per platform is covered in the policy doc] |
| T4 | **T**ampering | Artifact or patch modified in storage or CDN | Compromised CDN config, bucket write | Content-addressed keys (`sha256/<digest>`); signed manifest lists digest + exact length; device verifies before install; storage bucket writable only by workers; S3 Object Lock / versioning on artifacts [A]; TLS everywhere |
| T5 | Tampering | **Mix-and-match**: valid manifest A combined with assets of manifest B | Attacker serves old asset under new path | Manifest binds every asset digest; snapshot/timestamp sign the whole set (TUF snapshot role [V](https://theupdateframework.github.io/specification/latest/)) |
| T6 | Tampering | Patch applied to wrong base | Base bundle differs (OEM-modified, partial install) | Patch metadata includes base digest; verify base digest before patching and the reconstructed full-bundle digest after; on mismatch fall back to full bundle |
| T7 | Tampering | **Rollback attack**: serve an older signed release with a known bug | MITM/CDN replays release N−3 | Device stores highest seen `release_seq` per channel+runtime and rejects lower ones (TUF rollback [V](https://theupdateframework.github.io/specification/latest/)). A legitimate "rollback" is published as a **new** higher-seq release pointing at old content ("roll forward to old bits") |
| T8 | Tampering | **Freeze attack**: keep serving "no update" so a security fix never lands | Malicious mirror caches stale response | Timestamp metadata signed by an online key with a short expiry (e.g., 24–72 h [A]); device treats expired metadata as "cannot confirm latest" and surfaces telemetry; it does *not* brick, it keeps the current bundle (TUF indefinite freeze [V]) |
| T9 | Tampering | **Fast-forward**: inflated version numbers lock out future releases | Compromised online key signs seq = 2^63 | Seq increments validated server-side (+1 per release); root-signed recovery procedure resets trust (TUF fast-forward recovery [V]) |
| T10 | **R**epudiation | Publisher denies pushing a bad release; audit tampering | Insider deletes log rows | Append-only, hash-chained audit log in a separate schema plus WORM export to object storage; signed publish attestations (who, CI run, commit SHA, artifact digests); optional Sigstore/Rekor entry for publish events [V](https://docs.sigstore.dev/about/overview/) |
| T11 | **I**nfo disclosure | Cross-tenant artifact read | Guessable URL `/{app}/{release}.zip` | Unguessable content-addressed keys plus, for private tenants, CloudFront signed URLs/cookies with short TTL [A: feature exists, not fetched in this pass]; per-tenant prefixes with IAM conditions |
| T12 | Info disclosure | Secrets embedded in JS bundles | API keys in bundle | CLI pre-publish secret scanning; docs: bundles are public by nature |
| T13 | Info disclosure | Telemetry PII | install-id linkable to user | Random per-install IDs, no device identifiers; data minimisation; DPDP/GDPR handling (observability doc) |
| T14 | **D**oS | Update storm / thundering herd at publish | 10M devices fetch in 5 min | Staged rollout %, jittered check schedules, CDN absorbs downloads, check responses cacheable by (app, channel, runtime) with short TTL [P] |
| T15 | DoS | **Endless data**, zip bombs | Malicious artifact expands to 10 GB | Signed manifest declares exact compressed and uncompressed sizes; device enforces byte limits; workers unpack with quotas (TUF endless data [V]) |
| T16 | DoS | Check-endpoint flood | Botnet hits `/check` | CDN/WAF rate limiting (CloudFront flat-rate plans include IP-based rate limiting [V](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)); per-app quotas; edge-cached negative responses |
| T17 | **E**levation | **Tenant breakout** via IDOR / missing tenant filter | `GET /releases/:id` without tenant check | Tenant ID derived from the token, never from the request body; repository layer requires `tenant_id`; **PostgreSQL RLS** as defence in depth. RLS is default-deny when no policy exists, but owners and `BYPASSRLS` roles bypass it unless `FORCE ROW LEVEL SECURITY` is set [V](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), so the app connects as a non-owner role; automated cross-tenant tests |
| T18 | Elevation | Malicious upload exploits a worker | Zip-slip path traversal, malformed bsdiff input, decompression bomb | Workers run sandboxed (no network except storage, read-only FS, seccomp), per-job resource limits, path canonicalisation, fuzz the patcher |
| T19 | Elevation | SSRF via webhooks | Webhook URL → instance metadata endpoint | Egress proxy with deny-list of private ranges; IMDSv2; signed webhook payloads |
| T20 | Elevation | **Platform insider or compromised control plane pushes code** | Rogue engineer signs with a managed key | Tenant-held keys for high-assurance tenants (we cannot sign); for KMS-managed keys, KMS key policy requiring a separate signer role, 2-person approval, CloudTrail alerts. Root keys are offline and threshold (M-of-N) per TUF [V] |
| T21 | Supply chain | Poisoned SDK/CLI release | Stolen npm publish token | Publish from CI only with SLSA L3 provenance [V](https://slsa.dev/spec/v1.0/levels), npm provenance / Sigstore signing, maintainers with hardware 2FA, lockfiles, dependency review |
| T22 | Policy | Using OTA to ship native executable code or bypass review | Customer tries to swap native libraries | Out of scope by design: the device engine only loads framework-interpreted content (JS/Hermes bytecode, web assets, data). Native binaries are rejected by manifest schema; see policy doc |

### 4.4 Key hierarchy, rotation and offline root [P]

```mermaid
flowchart TD
  R["Platform Root (offline)<br/>threshold 3-of-5 Ed25519/P-256<br/>HSM tokens in separate custody;<br/>expiry 1–2 y"]
  R --> TSK["Timestamp + Snapshot key (online)<br/>AWS KMS / Cloud KMS, non-exportable<br/>expiry 30–90 d; rotates often"]
  R --> AR["App Root (per app)<br/>pinned in the binary as a SET of 2 keys<br/>(active + pre-rotated next)"]
  AR --> RK1["Release key (per app+environment)<br/>Mode A: tenant-held (HSM / sign-cmd / CI KMS)<br/>Mode B: our KMS, per-app key"]
  RK1 --> M["Signed release manifest<br/>{app, channel, runtimeId, seq, expires,<br/>artifacts:[{sha256, size, url}], patches:[{baseSha256, sha256, size}]}"]
  TSK --> T["Timestamp doc<br/>{latest seq per channel, snapshot hash, expires}"]
```

| Element | Custody | Pinned where | Rotation | Compromise response |
|---|---|---|---|---|
| **Platform root** | Offline HSMs (e.g., YubiHSM / smartcards [A]), M-of-N quorum, recorded ceremony, geo-separated custodians | Embedded in every SDK build, as a key *set* | Planned every 1–2 y via a new root signed by a threshold of old **and** new keys (TUF chain) | Out-of-band, per TUF ("root keys should be updated out-of-band" [V]); SDK release |
| **Timestamp/snapshot** | Online KMS (AWS KMS supports Ed25519 and P-256 [V]); cost $1/key/month, asymmetric requests about $0.15/10K [V](https://aws.amazon.com/kms/pricing/) | Delegated by root metadata | Frequent (30–90 d) with no app release, because the root re-delegates | Root signs a new delegation; worst case is freeze or DoS, not code execution, because the release key is separate |
| **App root** | Tenant (Mode A) or platform KMS (Mode B) | Binary embeds 2 public keys: active + next ("pre-rotation") | Promote next→active and publish a new next, signed by the current app root; **no new binary needed** while either pinned key survives | If both pinned keys are lost or compromised: new binary required. This is unavoidable, and the same as Expo and Shorebird |
| **Release key** | Mode A: tenant HSM/KMS via `--sign-cmd` (same pattern as Shorebird [V]); Mode B: per-app KMS key, signing gated by approval workflow | Delegated by app root | Routine (90–180 d [A]) or on staff change | App root revokes it; devices reject manifests by the revoked keyid |
| **API / CI credentials** | OIDC federation; scoped short-lived tokens | n/a | Automatic (minutes–hours) | Revoke; the signature boundary limits blast radius |

**[P] Why this beats a single embedded RSA key (the status quo):**
- Rotation without a binary, through pre-rotation and delegation.
- An online-key compromise does not equal arbitrary code execution, because the release and timestamp roles are split.
- Freeze and rollback are detectable.
- Tenants can keep us out of the signing path entirely, which is an enterprise selling point.

**Risks:** more complex SDK verification logic (needs fuzzing and test vectors), and clock skew affecting expiry checks (use server time hints plus generous windows; never brick on expiry). **Alternative considered:** full TUF via `python-tuf`/`go-tuf` clients. It is heavier on mobile and assumes a file-repository model. We adopt TUF *semantics* in a compact JSON manifest instead. An unresolved POC item is whether to make it wire-compatible with TUF metadata.

**[P] Sigstore usage:** use keyless signing for **our** SDK/CLI artifacts and for publish attestations (logged in Rekor). Do **not** require on-device Sigstore verification in v1, because certificate-chain plus inclusion-proof verification on every device is heavy and needs online trust-root updates. [A] Revisit later.

**[P] Device API auth and replay protection:** the check request carries app ID, channel, runtime ID, current release seq and a random install ID, over TLS. It is not secret-authenticated, because embedded keys are extractable. Authorisation lives in the signature, not in the request. Telemetry batches carry a monotonic counter plus timestamp, and the server drops duplicates within a window.

---

## 5. Infrastructure technology evaluation (A8, stack options only)

### 5.1 Backend language and framework

| Option | Pros | Cons / risks | Verdict |
|---|---|---|---|
| **NestJS on FastifyAdapter** [P recommended] | Modules + DI map cleanly onto bounded contexts (orgs, apps, releases, rollout, telemetry); TypeScript shared with CLI and RN/Capacitor SDK types; the Fastify adapter enables Fastify plugins and route constraints [V](https://docs.nestjs.com/techniques/performance) | Express-dependent recipes "may not work"; middleware sees raw Node objects, and `req.body` is undefined in middleware [V](https://docs.nestjs.com/techniques/performance); framework weight | ✔ for the control plane |
| Plain Fastify | Minimal overhead; schema-based validation | You build the module/DI structure yourself; weaker guardrails for a growing team | ✔ alternative for the hot device-API path if profiling shows the need |
| NestJS default Node adapter | NestJS's own benchmark: about 5% more req/s than Fastify adapter, about 50% more than Express [V](https://docs.nestjs.com/techniques/performance) | Fewer plugins | Acceptable; the adapter is swappable |
| Go / Kotlin services | Higher per-core throughput, static binaries | Two languages vs a TS-heavy CLI/SDK ecosystem | Revisit only for telemetry ingestion at very high volume |
| Edge functions (Cloudflare Workers) for `/check` | Global latency; $5/mo includes 10M requests, +$0.30/M [V](https://developers.cloudflare.com/workers/platform/pricing/) | Must replicate release state to KV (eventual consistency); vendor lock-in | Future optimisation at more than 1M devices |

**Why NestJS+Fastify wins [P]:** it gives one language across CLI, SDK JS layers and backend, an enforced modular structure (essential for a modular monolith), and an escape hatch to plain Fastify routes for hot paths.

### 5.2 Architecture style

| Option | Pros | Cons / risks | Verdict |
|---|---|---|---|
| **Modular monolith, 3 deployables from one repo** (control-api, device-api, workers) [P] | One DB transaction boundary for release state; simple ops; module boundaries enforced by lint rules; scale device-api separately | Needs discipline to keep modules decoupled; shared DB | ✔ v1 |
| Microservices | Independent scaling and deploys | Distributed transactions for publish→rollout→manifest; ops cost; premature for a small team | ✘ v1; extract telemetry ingestion first when needed |
| Serverless (Lambda + DynamoDB, as in Delta [V src]) | Scale-to-zero; low cost at small scale | DynamoDB access-pattern rigidity for multi-tenant RBAC and reporting; cold starts on the check path | Acceptable for self-host "lite" templates later |

### 5.3 Database

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **PostgreSQL (RDS/Aurora/Neon/self-host)** [P] | Relational fit for orgs→apps→channels→releases; JSONB for adapter-specific metadata; RLS for tenant defence in depth [V](https://www.postgresql.org/docs/current/ddl-rowsecurity.html); portable to self-host | Raw telemetry at 10M devices (500M events/month in §6) does not belong in OLTP Postgres | ✔ system of record; aggregates only |
| MySQL | Mature, cheap | Weaker RLS story | ✘ |
| DynamoDB | Serverless scale | Ad-hoc queries and joins for dashboards are hard | ✘ for control plane |
| ClickHouse (for events) | Columnar analytics | Another system | ✔ later, shared with the Observability module (see that doc) |

### 5.4 Cache and queue

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Valkey** (cache + BullMQ backend) [P] | BSD license, Linux Foundation [V](https://valkey.io/); cheaper than Redis OSS on ElastiCache (cache.t4g.small $0.0256/h vs $0.032/h [V, AWS price map 2026-12-10]) | Single-threaded semantics as with Redis | ✔ |
| Redis 8 | Tri-licensed RSALv2 / SSPLv1 / AGPLv3 [V](https://redis.io/legal/licenses/) | AGPL/SSPL obligations matter if we ship a self-hosted distribution bundling it [A] | Use managed only, or prefer Valkey |
| **BullMQ** [P] | Delayed jobs, retries with backoff, rate limiting, flows, schedulers; runs on Redis-compatible servers such as Valkey [V](https://docs.bullmq.io/) | Requires `maxmemory-policy noeviction` ("the **only** setting that guarantees the correct behavior") and AOF persistence [V](https://docs.bullmq.io/guide/going-to-production); groups are in commercial Pro [V] | ✔ for patch generation, webhooks, rollout schedulers |
| SQS | Fully managed, durable | No native flows; AWS lock-in | Alternative for the AWS-only SaaS |
| pg-boss / Graphile Worker (Postgres queues) | One fewer system | Load on primary DB | ✔ for self-host lite |
| Kafka / Redpanda / Kinesis | High-throughput telemetry streams | Ops heavy | Only for observability-scale ingestion |
| Temporal | Durable workflows (rollouts) | Extra platform | Future, if rollout orchestration grows complex |

### 5.5 Object storage

| Option | Price (official, 2026-12-22) | Egress | Verdict |
|---|---|---|---|
| **S3 Standard** (us-east-1) | $0.023/GB-mo first 50 TB; PUT $0.005/1K; GET $0.0004/1K (i.e., $0.004/10K) [V, Price List API pub. 2026-12-14](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonS3/current/us-east-1/index.json) | To internet $0.09/GB first 10 TB after the 100 GB global free tier [V, AWSDataTransfer pub. 2026-12-16](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSDataTransfer/current/us-east-1/index.json); to CloudFront free [V](https://aws.amazon.com/s3/pricing/) | ✔ with CloudFront |
| **Cloudflare R2** | $0.0185/GB-mo Standard (pre-2027 PAYG subscriptions keep $0.015 until 2027-03-15); Class A $4.50/M, Class B $0.36/M [V](https://developers.cloudflare.com/r2/pricing/) | **Free** [V] | ✔ strongest egress economics |
| GCS Standard (us-central1) | about $0.020/GiB-mo; Class A $0.005/1K; Class B $0.0004/1K [V](https://cloud.google.com/storage/pricing) | $0.12/GiB 0–10 TiB [V] | Only if on GCP |

**[P]** Put storage behind a `BlobStore` port (S3 API as the lowest common denominator). R2, MinIO and GCS (via S3 interop) all fit, which keeps self-hosting possible.

### 5.6 CDN

| Option | Pricing (official) | Pros | Cons / risks |
|---|---|---|---|
| **CloudFront PAYG** | First 1 TB free; US/EU $0.085 (next 9 TB), $0.080 (next 40 TB), $0.060 (next 100 TB) … $0.020 (>5 PB); India $0.109 → $0.072; HTTPS $0.0100/10K after 10M free; origin fetch from AWS free [V](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/) | Native S3 OAC; signed URLs; Lambda@Edge / Functions | Most expensive per GB at our scales |
| **CloudFront flat-rate** | Free $0 (1M req, 100 GB); Pro $15 (10M req, 50 TB); Business $200 (125M req, 50 TB); Premium $1,000 (500M req, 50 TB) [V](https://aws.amazon.com/cloudfront/pricing/) | No overage charges; WAF/DDoS included; "allowances are not hard limits", but sustained excess may see "traffic delivery … adjusted" [V](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html) | Allowances are per distribution; delivery degradation risk if exceeded |
| **Cloudflare CDN + R2** | Plans: Free $0, Pro $20/$25, Business $200/$250 [V](https://www.cloudflare.com/plans/network-cdn/); R2 egress free [V] | Lowest egress cost; Workers for edge logic | CDN terms (Free/Pro/Business): Cloudflare may limit service for "video or a disproportionate percentage of pictures, audio files, or other large files" unless using paid Developer Platform services [V](https://www.cloudflare.com/service-specific-terms-application-services/). **[A]** Serving bundles from R2 (part of the Developer Platform) is the intended path; confirm in writing before relying on it |
| **Bunny CDN** | Standard: NA/EU $0.01/GB, Asia/Oceania $0.03, S. America $0.045, ME/Africa $0.06; Volume network $0.005/GB (first 500 TB), $0.004 (500 TB–1 PB); no request fees; $1 minimum [V](https://bunny.net/pricing/cdn/) | Very cheap; simple | Volume network has only 10 PoPs [V]; fewer enterprise controls [A] |
| **Fastly** | NA/EU $0.12/GB (100 GB–10 TB), $0.08 (next 10 TB); India $0.28; requests $0.01/10K after 1M free; packages from $1,500/mo [V](https://www.fastly.com/pricing) | Instant purge, VCL/Compute | Most expensive per GB at small/mid scale |

**[P] Recommendation:**
- **v1 SaaS:** S3 + CloudFront, because it is the simplest secure origin (OAC) and gives one bill. A flat-rate Business plan ($200) covers up to about 1M devices in our model (≈11 TB, ≈97M requests).
- **Abstract the CDN** behind a `DeliveryProvider` interface (URL signing, purge, log ingestion) and add **Bunny or Cloudflare R2 as an egress-optimised tier** once egress passes about $1K/month.
- **Multi-CDN** for enterprise or China later.

Because artifacts are integrity-protected by signatures (§4), a cheaper CDN does **not** weaken security. It only changes availability.

### 5.7 Compute and orchestration

| Option | Price | Verdict |
|---|---|---|
| **ECS on Fargate (ARM)** [P] | $0.0000089944/vCPU-s (= $0.0324/vCPU-h) and $0.0000009889/GB-s (= $0.00356/GB-h), us-east-1 [V](https://aws.amazon.com/fargate/pricing/) | ✔ v1: no cluster ops |
| EKS / Kubernetes | Control-plane fee plus ops | Only when we ship a **self-hosted enterprise Helm chart** or run multi-region at scale |
| ALB | $0.0225/h + $0.008/LCU-h [V](https://aws.amazon.com/elasticloadbalancing/pricing/) | ✔ |

---

## 6. Scale and cost model (A10)

### 6.1 Assumptions (all **[A]** unless marked)

| Symbol | Assumption | Value | Rationale |
|---|---|---|---|
| N | Monthly active devices | 1K / 10K / 100K / 1M / 10M | brief |
| C | Update checks per device per month | **90** (3/day: cold start + 2 foregrounds) | typical OTA SDK check-on-launch/resume |
| s_c | Check response size | **1 KB** | small JSON (signed manifest reference) |
| R | Releases per app per month | **4** (weekly) | |
| a | Adoption within the month | **0.9** | |
| D = R·a | Downloads per device per month | **3.6** | |
| F | Full update size (compressed JS/Hermes bundle + changed assets) | **3 MB** | mid-size RN app; sensitivity below |
| P | Delta patch size | **0.75 MB** (= 25% of full) | Expo's ~75% reduction claim [V](https://docs.expo.dev/eas-update/bundle-diffing/); Bitrise observed 33–90% [V](https://bitrise.io/blog/post/up-to-90-smaller-updates-secured-and-free-whats-new-in-bitrise-codepush) |
| f | Full-bundle fallback share (no base, base mismatch, fresh install) | **10%** | |
| E = (1−f)·P + f·F | Effective MB per download with delta | **0.975 MB** | 0.9×0.75 + 0.1×3 |
| T | Telemetry: events / batched requests per device per month | **50 events / 10 requests** | about 5 lifecycle events per download + session heartbeats |
| Units | Decimal: 1 GB = 1,000 MB | | |
| Region | Pricing in us-east-1 / CloudFront US-EU tier | | India traffic is about 1.3x on CloudFront ($0.109 vs $0.085 first tier [V]) |

### 6.2 Volume formulas and results

- Checks/month = N · C
- Check egress (GB) = N · C · s_c / 10^6
- Downloads/month = N · D
- Download egress, full (GB) = N · D · F / 1000
- Download egress, delta (GB) = N · D · E / 1000
- CDN requests ≈ N·C + 2·N·D (manifest + artifact per download)
- Average check RPS = N·C / 2,592,000 s (peak ≈ 5–10× average [A])

| N | Checks/mo | Avg check RPS | Downloads/mo | Egress full (GB) | Egress delta (GB) | CDN requests/mo | Telemetry req/mo | Events/mo |
|---|---|---|---|---|---|---|---|---|
| 1K | 90,000 | 0.03 | 3,600 | 10.9 | 3.6 | 97,200 | 10,000 | 50,000 |
| 10K | 900,000 | 0.3 | 36,000 | 108.9 | 36.0 | 972,000 | 100,000 | 500,000 |
| 100K | 9,000,000 | 3.5 | 360,000 | 1,089 | 360 | 9.72M | 1M | 5M |
| 1M | 90,000,000 | 34.7 | 3.6M | 10,890 | 3,600 | 97.2M | 10M | 50M |
| 10M | 900,000,000 | 347 | 36M | 108,900 | 36,000 | 972M | 100M | 500M |

(Egress includes check responses: 0.09 / 0.9 / 9 / 90 / 900 GB.)

**Worked example (10M, full bundles):** 10,000,000 × 3.6 × 3 MB = 108,000 GB, plus checks 10,000,000 × 90 × 1 KB = 900 GB, for 108,900 GB in total.

### 6.3 Egress cost by provider (USD/month)

Prices as of 2026-12-22 ([V] links in §5.5–5.6). Formula per provider = Σ tier_GB × tier_price.

**CloudFront PAYG, 10M full:** 1,000×$0 + 9,000×$0.085 + 40,000×$0.080 + 58,900×$0.060 = $0 + $765 + $3,200 + $3,534 = **$7,499**. Requests: (972M − 10M)/10K × $0.01 = **$962**.

| N | CloudFront PAYG full | CloudFront PAYG delta | CloudFront requests | S3 direct full* | S3 direct delta* | Bunny Std NA/EU full | Bunny Std delta | Bunny Volume full | Bunny Volume delta | Fastly NA full** | Fastly delta** | Cloudflare R2 (egress) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1K | $0 | $0 | $0 | $0 | $0 | $1 (min) | $1 | $1 | $1 | $0 | $0 | $0 |
| 10K | $0 | $0 | $0 | $0.80 | $0 | $1.09 | $1 | $1 | $1 | $1.07 | $0 | $0 |
| 100K | $7.57 | $0 | $0 | $89 | $23 | $10.89 | $3.60 | $5.45 | $1.80 | $119 | $31 | $0 |
| 1M | $836 | $221 | $87 | $968 | $315 | $109 | $36 | $54 | $18 | $1,259 | $420 | $0 |
| 10M | **$7,499** | **$2,845** | $962 | $8,435 | $3,103 | $1,089 | $360 | $545 | $180 | $9,100 | $3,268 | $0 (+ ≤$9 Class B if uncached) |

\* Direct-from-S3 serving is shown only for comparison; it is not recommended (no edge cache, $0.09/GB [V]).
\*\* Fastly publishes only two tiers to 20 TB. Beyond that I applied $0.08/GB [A]; Fastly says high volume is custom-priced [V].
Bunny Standard uses the NA/EU rate; an Asia-heavy audience is 3x ($0.03/GB [V]).
**Flat-rate alternative:** CloudFront Business ($200/mo, 50 TB, 125M requests [V]) covers the 1M tier (10.9 TB, 97M requests). At 10M, 972M requests exceeds Premium's 500M allowance, so it would need a configurable Premium level or custom pricing [V](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html).

**Sensitivity at 10M devices [A]:** with an 8 MB full bundle and 8 releases/month, egress becomes 576.9 TB full and 188.1 TB delta. That costs **$26,272 vs $11,489** on CloudFront PAYG, or **$2,808 vs $940** on Bunny Volume. Egress scales linearly with F × R × a, so bundle size and release cadence are the levers that matter.

### 6.4 Core platform cost (compute, DB, cache, LB) [P sizing, V unit prices]

Unit prices are on-demand, us-east-1, 730 h/month:
- Fargate ARM task (1 vCPU, 2 GB) = (0.0324 + 2×0.00356) × 730 = **$28.85**
- RDS PostgreSQL db.t4g.medium $0.065 Single-AZ / $0.129 Multi-AZ; db.m7g.large $0.168 / $0.337; db.r7g.xlarge $0.478 / $0.956 per hour; gp3 storage $0.115 (Single-AZ) / $0.23 (Multi-AZ) per GB-month ([V, Price List API pub. 2026-12-18](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDS/current/us-east-1/index.json))
- ElastiCache Valkey: cache.t4g.small $0.0256/h, cache.t4g.medium $0.052/h, cache.m7g.large $0.1264/h, cache.r7g.large $0.1752/h ([V, AWS metered-unit map behind the pricing page, pub. 2026-12-10](https://aws.amazon.com/elasticache/pricing/))
- ALB $0.0225/h + $0.008/LCU-h [V]

| Tier | Sizing [P/A] | Arithmetic | $/month |
|---|---|---|---|
| 1K–10K | 2 tasks; RDS t4g.medium Single-AZ, 20 GB; Valkey t4g.small ×1; ALB 1 LCU | 57.70 + 47.45 + 2.30 + 18.69 + 22.27 | **$148** |
| 100K | 3 tasks; RDS t4g.medium Multi-AZ, 50 GB; Valkey t4g.medium ×2; ALB 2 LCU | 86.55 + 94.17 + 11.50 + 75.92 + 28.11 | **$296** |
| 1M | 6 tasks; RDS m7g.large Multi-AZ, 200 GB; Valkey m7g.large ×2; ALB 5 LCU | 173.10 + 246.01 + 46.00 + 184.54 + 45.62 | **$695** |
| 10M | 20 tasks; RDS r7g.xlarge Multi-AZ, 1 TB + r7g.xlarge read replica; Valkey r7g.large ×2; ALB 20 LCU | 576.99 + 697.88 + 230.00 + 348.94 + 255.79 + 133.22 | **$2,243** |

**Excluded [A]:** NAT gateways, CloudWatch/logs, KMS (about $1/key/month [V]; with Mode A tenant-held keys we pay nothing per tenant), backups beyond the free allocation ($0.095/GB-month [V]), Savings Plans or Reserved discounts (typically lower, not modelled), and the raw telemetry store. 500M events/month at 10M devices belongs in the Observability module's ClickHouse/S3 pipeline, not RDS. Artifact storage is small: for example, 2,000 apps × 12 months × 4 releases × 2 platforms × about 5 MB ≈ 1 TB ≈ **$23/month** on S3 [A inputs, V price].

### 6.5 Totals and the egress share

| N | Core | + CloudFront PAYG full (egress + requests) | + CloudFront PAYG delta | + Bunny Volume delta | Egress share (CloudFront full) |
|---|---|---|---|---|---|
| 1K | $148 | $148 | $148 | $149 | ~0% (free tier) |
| 10K | $148 | $148 | $148 | $149 | ~0% |
| 100K | $296 | $304 | $296 | $298 | 2% |
| 1M | $695 | $1,618 | $1,003 | $713 | 57% |
| 10M | $2,243 | **$10,704** | **$6,050** | **$2,423** | **79%** |

**Findings:**
1. **[A]** Below 100K devices, free tiers make the bill almost entirely fixed infrastructure.
2. **[A]** From about 1M devices, **egress is the dominant cost**: 79% of the 10M bill with full bundles on CloudFront PAYG.
3. **[A]** **Delta patching** cuts download egress by 1 − 0.975/3 = **67.5%** in this model. At 10M on CloudFront it saves about $4,650/month.
4. **[A]** **CDN choice** matters as much as delta. CloudFront PAYG at $0.06–0.085/GB versus Bunny Volume at $0.005/GB or R2 at $0 is a 10–20x difference, with no security impact under signed manifests.
5. **[P]** Cache `/check` at the edge, keyed by (app, channel, runtimeId, platform), with a 30–60 s TTL and client-side deterministic bucketing from the signed rollout %. Origin load then drops from 347 RPS average to roughly (#distinct keys / TTL), and the 10M tier needs far fewer tasks than sized above. Trade-off: rollout bucketing moves to the client. That is acceptable because rollout % is not a security boundary, but per-device targeting rules would need a non-cached path.

### 6.6 Scale engineering notes

| Concern | Recommendation [P] |
|---|---|
| Concurrent downloads at publish | Staged rollout (1→5→25→100%) plus jittered checks; the CDN absorbs load, and origin sees only cache misses (content-addressed, immutable, `Cache-Control: immutable`) |
| DB load | Checks served from Valkey/edge cache; Postgres handles control-plane writes and aggregated counters. Raw events go to a stream → ClickHouse/S3 (observability doc) |
| Queue throughput | BullMQ for low-volume, high-value jobs (patch generation O(releases × bases), webhooks). Telemetry does **not** go through BullMQ |
| Rate limiting | CDN/WAF at the edge; per-app token buckets in Valkey at device-api |
| Regions / DR | v1: single region, Multi-AZ RDS, cross-region S3 replication of artifacts and manifests (devices keep working from the CDN if the API is down, because the current bundle is never removed). Later: read-only device-api replicas in a second region |
| Failure mode | If the device API is unreachable, the device keeps running its current verified bundle. The OTA outage is never an app outage |

---

## 7. Unresolved questions

1. Android <33 Ed25519: which audited implementation, and what binary-size cost? Or default to P-256 natively (§3.3)? POC needed.
2. Make the manifest wire-compatible with TUF metadata, or stay with a compact custom format?
3. Cloudflare CDN terms: written confirmation that serving OTA bundles from R2 via custom domain is compliant at scale (§5.6).
4. CloudFront flat-rate plans: suitability for multi-tenant traffic on one distribution, and the real-world behaviour of "traffic delivery might be adjusted".
5. Competitor details I could not verify from primary sources: Revopush diff/signing, Stallion signing algorithm, Capawesome rollout controls, Codemagic Patch internals, Pushy.
6. Real-world patch-size distribution for RN/Hermes, Capacitor web bundles and Flutter: our 25% figure relies on vendor claims. Measure in POC.
7. Telemetry-poisoning defences (attestation availability and policy per platform): coordinate with the policy and observability docs.
8. Whether per-tenant KMS keys (Mode B) at $1/key/month plus signing approvals are acceptable at long-tail free-tier volumes, or whether free tiers should be Mode A only.
