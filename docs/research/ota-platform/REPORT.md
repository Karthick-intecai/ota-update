# Universal Mobile OTA + Observability Platform: Final Research Report

- **Research date:** 2026-12-22
- **Phase:** Research and architecture only. There is no application code here. Interface sketches and diagrams are design proposals.
- **Inputs:** [00-brief.md](./00-brief.md) · [01-frameworks-delta-policy.md](./01-frameworks-delta-policy.md) (frameworks, Zepto Delta source, Expo protocol, store policy) · [02-competitors-security-cost.md](./02-competitors-security-cost.md) (OTA competitors, threat model, signing, infra stack, OTA cost) · [03-observability.md](./03-observability.md) (observability module, B1–B14)
- **Labels:** **[V]** verified on 2026-12-22 against a primary source (URL here or in the linked note) · **[A]** assumption or estimate · **[P]** proposed design. Everything designed in this report (ER model, API, adapter contract, CLI, dashboard IA, roadmap, timeline, cost sizing) is **[P]** unless marked otherwise.

## Contents

0. [Executive summary](#0-executive-summary)
1. [Direct answers to the 11 questions](#1-direct-answers-to-the-11-questions)
2. [Corrections, source notes and synthesis checks](#2-corrections-source-notes-and-synthesis-checks)
3. [Feasibility](#3-feasibility)
4. [Framework capability matrix](#4-framework-capability-matrix)
5. [Store compliance](#5-store-compliance)
6. [Competitor analysis (OTA and observability)](#6-competitor-analysis)
7. [Zepto Delta source analysis (reference only)](#7-zepto-delta-source-analysis-reference-only)
8. [Universal vs framework-specific components](#8-universal-vs-framework-specific-components)
9. [Unified release identity](#9-unified-release-identity)
10. [Framework adapter architecture](#10-framework-adapter-architecture)
11. [Backend architecture](#11-backend-architecture)
12. [ER diagrams](#12-er-diagrams)
13. [Infrastructure diagram](#13-infrastructure-diagram)
14. [Sequence diagrams](#14-sequence-diagrams)
15. [API design](#15-api-design)
16. [SDK architecture (OTA engine and observability SDK)](#16-sdk-architecture)
17. [CLI architecture and workflows](#17-cli-architecture-and-workflows)
18. [Security and threat model](#18-security-and-threat-model)
19. [Dashboard information architecture](#19-dashboard-information-architecture)
20. [Cost and scale (OTA + observability combined)](#20-cost-and-scale-ota--observability-combined)
21. [Differentiation classification](#21-differentiation-classification)
22. [Observability deliverables (B14)](#22-observability-deliverables-b14)
23. [Major decisions (alternatives, pros, cons, risks, rationale)](#23-major-decisions)
24. [POC roadmap (7 POCs)](#24-poc-roadmap)
25. [MVP scope, V1 roadmap, enterprise roadmap](#25-mvp-scope-v1-roadmap-enterprise-roadmap)
26. [Timeline](#26-timeline)
27. [Tech stack](#27-tech-stack)
28. [Risk register](#28-risk-register)
29. [Unresolved questions](#29-unresolved-questions)
30. [Addendum A: Flutter support (tiered)](#30-addendum-a-flutter-support-tiered)
31. [Addendum B: MCP server and RAG / AI layer](#31-addendum-b-mcp-server-and-rag--ai-layer)

> **Addendum note (2026-12-22):** §30–§31 were added after the first synthesis, from [04-flutter.md](./04-flutter.md) and [05-mcp-rag-ai.md](./05-mcp-rag-ai.md). Where an addendum conflicts with an earlier section (Flutter scope, AI placement in the roadmap), **the addendum wins**. The affected rows in §1, §25 and §28 are updated inline.

---

## 0. Executive summary

**Verdict: feasible if scoped honestly.** One control plane, release model, signing system, CDN pipeline, CLI and dashboard can serve every major mobile framework. What each framework can *update* over the air differs, and the platform has to say so per framework.

- **Logic OTA works only for interpreted runtimes** [V]. React Native and Expo (JS/Hermes bundles), Lynx (template bundles) and Capacitor (web assets) can change app logic without a store release. Store policy allows interpreted code with conditions and prohibits downloaded native executable code (Apple DPLA 3.3.1(B) and Guideline 2.5.2, Google Play Device and Network Abuse policy; see [01 §9](./01-frameworks-delta-policy.md#9-platform-policy-a7)). **Native Kotlin and Swift apps get content, config and SDUI updates only.** **Flutter is supported in tiers** (§30): observability plus signed content, config and Remote Flutter Widgets (rfw) SDUI in V1; "bring your own Shorebird" release health for code push. Our own engine fork is rejected: it needs a private Dart SDK and an iOS linker with no public source, and Android patches are native `libapp.so` replacements.
- **AI layer: MCP server + RAG** [P] (§31). A remote MCP server (spec 2026-07-28, Streamable HTTP, OAuth 2.1) exposes OTA and observability tools to AI assistants. Destructive tools only create change requests that a human approves in the dashboard with WebAuthn, and MCP never signs. RAG uses pgvector hybrid search over per-issue documents, and every number comes from structured queries. Read-only MCP lands in the Observability MVP; RAG and approvals land in V1.
- **We build our own engine. Zepto Delta is a reference only** [V]. It uses MD5 with no signatures, an unauthenticated check endpoint cached for 7 days, an IAM-only admin plane with no tenants, crash recovery on Android only, and a 99-release cap. We take four *ideas* from it, rewritten from scratch: Hermes `-base-bytecode` diffing, uploading the embedded bundle as the first patch base, full-bundle fallback, and a resumable install state machine.
- **Expo goes first, as a protocol facade** [P]. A third-party server can serve stock `expo-updates` clients through the published Expo Updates v1 protocol [V], so there is no client SDK to maintain. **Bare React Native ships in the same MVP** on our own native device engine (Kotlin and Swift). That engine is the shared core that Lynx, Capacitor and native content adapters reuse later.
- **The differentiator is OTA-aware release health** [P]. Competitors serve one framework family each [V]. Sentry records the OTA update as a tag, not a release dimension [V]. We key every session, crash, span and replay on one identity: native build × runtime ID × OTA update × channel × rollout cohort. A sequential-statistics evaluator uses it to **auto-pause** bad rollouts, and to auto-roll back only where the adapter declares rollback safe.
- **Security is stronger than the status quo** [P]. Manifests are signed with Ed25519 (RSA only inside the Expo facade) under a TUF-inspired key hierarchy: offline threshold root, per-app keys that can rotate without a new binary, an online timestamp key, monotonic sequence numbers and signed expiry. Signing is included on every tier. Tenants can hold their own release keys, which keeps us out of the signing path.
- **Architecture** [P]: a TypeScript modular monolith (NestJS on Fastify) with three deployables (control API, device API, workers), PostgreSQL with RLS, Valkey and BullMQ, S3-compatible storage with a pluggable CDN, ClickHouse for telemetry, and a separate ingest edge for observability. No Kubernetes and no microservices in v1.
- **Cost** [A, from official price lists]: about $430/month at 1K–10K devices, dominated by fixed minimums. About $2.5–2.7K/month at 1M devices with observability included, compared with roughly $5.6K at list price for Expo Enterprise plus Sentry Team at similar volume. At 10M devices it is $8.9–12.5K/month. CDN egress and ClickHouse dominate, and delta patching cuts OTA egress by about 67%.
- **Timeline** [A]: with 5–6 engineers, POCs take 2–3 months and the **OTA MVP (Expo + bare RN, single region, beta) lands 6–9 months from start**. The observability MVP with auto-pause follows 4–6 months later, or overlaps it if three more engineers join. V1 lands about 6–9 months after the MVP. Enterprise features arrive from about month 18.
- **Biggest risks:** price compression (about $0.0005–0.002 per MAU at 1M, and Bitrise is free to 100K MAU) [V]; drift in Expo's unspecified client headers [V]; Apple's ambiguous wording in Guideline 2.5.2 [V/A]; device-engine bricking bugs; and legal items (Sentry's server is FSL, DPDP commencement dates).

---

## 1. Direct answers to the 11 questions

| # | Question | Answer |
|---|---|---|
| 1 | **Is it feasible?** | **Yes, with scoping.** The universal parts are the control plane, release and rollout model, signing, delivery, CLI, dashboard, telemetry and release health. Logic OTA is feasible only for interpreted runtimes (RN, Expo, Lynx, Capacitor). Native apps get content, config and SDUI. Native code OTA is prohibited and will not be built [V] ([01 §9.2](./01-frameworks-delta-policy.md#92-permitted--restricted--prohibited-matrix)). |
| 2 | **Which frameworks genuinely support OTA?** | [V] React Native (JS/Hermes bundle; Nitro's JS rides along), Expo (protocol v1 + bsdiff), Lynx (template bundle through `loadTemplate`/`TemplateBundle`; compatibility rules undocumented, POC needed), Capacitor/Ionic (web layer), NativeScript (CodePush-derived plugin, low demand [A]), Expo Exact (its own built-in signed OTA, pre-1.0), Flutter Dart code push only through Shorebird's modified engine (hosted-only; self-hosting refused in writing; not rebuildable from public repos, see §30). Flutter `dart_eval`/`flutter_eval` interpretation at pre-declared points is a Labs option pending a POC. |
| 3 | **Which allow only content/config updates?** | Native Android (Kotlin/Java), native iOS (Swift/ObjC) and, on our platform, **Flutter** (content, config, rfw SDUI; code push only via the customer's own Shorebird account, §30). They can take remote config, SDUI rendered by shipped components, downloadable content, and interpreted JS/WebView content with conditions [V]. Kotlin/Swift functionality cannot change OTA. Play Feature Delivery is the only sanctioned way to deliver code after install, and still needs an AAB upload to Play [V/A]. |
| 4 | **Which require a new native build?** | Every framework needs one for native changes: RN/Expo native modules and SDK upgrades (a new runtimeVersion/fingerprint), Nitro `.nitro.ts` spec changes, Lynx engine or native-module changes, Capacitor plugins, Flutter engine/native code, any DEX/.so on Android, any Swift/ObjC on iOS [V]. Signing-root loss also needs a new binary (§18). |
| 5 | **Build on Delta or our own engine?** | **Our own engine.** Delta is a reference only: MD5 with no signing, an unauthenticated 7-day-cached check, an IAM/Lambda admin plane, Android-only string-matched crash recovery, a 99-release key truncation, RN-only, and no tenant model [V] ([01 §3](./01-frameworks-delta-policy.md#3-zepto-delta-deep-dive-reference-only--we-are-not-forking-it)). Its license text is also ambiguous ("MIT" headed "All rights reserved") [V]. We reimplement four ideas independently (§7). |
| 6 | **Which components can be shared?** | Control plane, release/deployment/rollout model, artifact store + CDN, signing and key management, manifest format, targeting and bucketing, generic bsdiff patch worker, telemetry ingest and release health, CLI core, dashboard, **and the native device engine (Kotlin/Swift) for every adapter except Expo**. Framework-specific parts are the build step, runtime-ID derivation, the device "host binding" (activation and health signal), and protocol facades (Expo). See §8. |
| 7 | **What should the initial architecture be?** | A modular monolith (NestJS + Fastify) with three deployables, plus an ingest edge when observability starts. PostgreSQL (RLS) as the system of record, Valkey + BullMQ, S3 behind a `BlobStore` port, CloudFront behind a `DeliveryProvider` port, KMS for the online timestamp key, an offline threshold root, ClickHouse Cloud for lifecycle and observability events from day one. One region, Multi-AZ. See §11 and §13. |
| 8 | **Which framework first?** | **Expo first, as a protocol facade** (stock `expo-updates`, no SDK to maintain, largest demand, ranked #1 in [01 §8](./01-frameworks-delta-policy.md#8-ranking)). **Bare React Native in the same MVP**, on our own device engine. That validates the universal engine and delivers Ed25519/anti-rollback/early release identity, which the Expo client cannot. Then Capacitor (the Appflow end-of-life on 2027-12-31 is a migration window [V]), Lynx, native content and Flutter Tier 0/1 (observability + content/config/rfw) in V1, with "bring your own Shorebird" in V1+ (§30). |
| 9 | **Realistic MVP timeline?** | [A] With 5–6 engineers: **6–9 months from start to an OTA MVP beta** (including 2–3 months of POCs). Observability MVP with auto-pause: **+4–6 months** (or in parallel with +3 engineers). V1: **+6–9 months after MVP**. With a 3-person team, multiply by about 1.6–2×. See §26. |
| 10 | **Biggest technical and business risks?** | Technical: Expo's unspecified headers drifting across SDK versions; device-engine rollback correctness (a brick risk); Ed25519 on Android below API 33; undocumented Lynx bundle compatibility; ClickHouse sizing; telemetry poisoning triggering false pauses. Business: per-MAU price compression and Bitrise's free 100K-MAU tier [V]; Expo controlling the Expo funnel; single-framework competitors being "good enough". Policy: Apple 2.5.2 wording. Legal: Sentry's FSL, hot-updater trademark terms, DPDP dates. See §28. |
| 11 | **Best route to extensibility?** | A versioned **two-sided adapter contract**: a TypeScript build-side plugin plus a Kotlin/Swift `HostBinding` over one shared native engine. The backend sees only **opaque runtime IDs, typed artifact roles, capability flags and JSON-Schema-validated metadata**. Protocol facades live at the device-API edge. A public conformance test kit certifies adapters. Capability flags gate risky features such as auto-rollback (§10). |

---

## 2. Corrections, source notes and synthesis checks

| Item | Status |
|---|---|
| The Lynx UI framework is **`lynx-family/lynx`**. `bytedance/lynx` is an unrelated video-generation repo. | [V] [01 §Source snapshot](./01-frameworks-delta-policy.md#source-snapshot-commits-read) |
| Nitro is now **`margelo/nitro`** (`mrousavy/nitro` 301-redirects). V1 requires RN ≥ 0.88 with the New Architecture and is alpha. | [V] [01 §7.1](./01-frameworks-delta-policy.md#71-nitro-modules-v) |
| **Expo Exact** is real (`expo/exact`, created 2026-11-02, MIT, pre-1.0). It has its own Ed25519-signed delivery crate. It is not an expo-updates variant. | [V] [01 §7.2](./01-frameworks-delta-policy.md#72-expo-exact-v) |
| Microsoft retired App Center on **2025-03-31** and archived the CodePush server and SDK on **2025-05-20**. | [V] [MS Learn](https://learn.microsoft.com/en-us/appcenter/retirement), [repo](https://github.com/microsoft/code-push-server) |
| **Ionic Appflow** has no new sales. Existing access ends **2027-12-31**. | [V] [Ionic blog](https://ionic.io/blog/important-announcement-the-future-of-ionics-commercial-products) |
| **Sentry**: server, Relay and Snuba are FSL-1.1-Apache-2.0 and Symbolicator is FSL-1.1-MIT, so none can be offered as a competing SaaS. Mobile SDKs are MIT. | [V] [03 §2.1](./03-observability.md#21-licensing-and-what-it-means-for-us) |
| Expo bsdiff timing: note 02 says "SDK 55 beta", note 01 says "on by default from SDK 56, patches against embedded from SDK 58". These are consistent: beta in 55, default in 56, embedded base in 58. | Reconciled from the cited [bundle-diffing doc](https://docs.expo.dev/eas-update/bundle-diffing/) [V] |
| **New primary-source checks in this synthesis:** none. The three notes did not conflict on any fact a design decision here depends on. Facts that are still unverified are carried as [A] and listed in §29. | — |

---

## 3. Feasibility

| Dimension | Feasibility | Basis |
|---|---|---|
| Universal control plane, release model, CLI, dashboard | **High** | Every framework reduces to: native build → compatibility key → signed set of artifacts → channel/rollout → device lifecycle events. hot-updater's adapter contract with an opaque `nativeCompatibilityKey` is OSS precedent [V] ([02 §2.3](./02-competitors-security-cost.md#hot-updater-gronxb)). |
| Expo without our own SDK | **High** | Published protocol v1 for self-hosters plus Expo's reference server [V]. Caveat: bsdiff and some request headers are implemented in the client but not in the spec [V] ([01 §4.2](./01-frameworks-delta-policy.md#42-unspecified-but-implemented-client-behaviour-v-filedownloaderkt)). |
| Bare RN with our own engine | **High** | Well understood (CodePush, Delta, expo-updates in bare RN) [V]. The work is in rollback correctness. |
| Lynx | **Medium–High** | Loader is pluggable (`LynxTemplateProvider`, `TemplateBundle.fromTemplate`) [V]. The compatibility key is undocumented [A]. |
| Capacitor | **High** | Swap the web directory. Multiple vendors already do this [V]. |
| Native Kotlin/Swift logic OTA | **Not feasible / prohibited** | DPLA 3.3.1(B), Guideline 2.5.2, Play DNA policy [V]. Only content/config/SDUI. |
| Flutter | **Infeasible for v1** | Needs an engine fork plus an iOS interpreter (Shorebird) [V]. Partnering is the alternative. |
| Release-health-driven auto-pause | **High (statistically bounded)** | A concurrent-control design with sequential tests [P] ([03 §13.3](./03-observability.md#133-auto-pause--rollback-statistics-p)). Small apps (under about 2K sessions/day) may never reach the auto-action thresholds, so they get human gates. |
| Unit economics | **Feasible but thin on price alone** | Our infra at 1M devices ≈ $0.0007–0.001/device/month for OTA [A], against market prices of $0.0005–0.002/MAU [V]. We have to win on universality, security and release health. |

---

## 4. Framework capability matrix

Condensed from [01 §2](./01-frameworks-delta-policy.md#2-framework-capability-matrix) and [03 §5](./03-observability.md#5-framework-capability-matrix-b14). The last three columns are our plan [P].

| Framework | OTA-updatable surface [V] | Compatibility key | New binary needed for | Our adapter type [P] | Rollback capability [P] | Observability hooks | Phase [P] |
|---|---|---|---|---|---|---|---|
| **Expo** (managed/CNG/bare) | JS launch asset + manifest assets | `runtimeVersion` (`fingerprint` any workflow; `appVersion`/`nativeVersion` CNG only) [V] | Native modules, SDK upgrades | **Server-side protocol facade** (no client SDK) | Client rolls back to last successful update before `CONTENT_APPEARED` (≤10 s) [V]. Server: `rollBackToEmbedded` directive or roll forward to old bits | RN SDK + `ota_updates` context [V] | **MVP** |
| **React Native (bare)** | JS/Hermes bundle + assets | Our fingerprint (native dirs + RN/Hermes version + Nitro generated code) | Native code, RN upgrade (bytecode version) | **Own SDK** = shared native engine + RN binding | Last-known-good + embedded, launch health check on both OSes | Native core + JS facade | **MVP** |
| **Nitro Modules** | Only the JS calling HybridObjects | Covered by the RN fingerprint (must include Nitrogen output) [A] | Any `.nitro.ts` change | None (RN/Expo adapter) | as RN | as RN | MVP (via RN) |
| **Capacitor / Ionic** | Web layer (HTML/CSS/JS) [V] | Native project + plugin fingerprint | Plugins, native project | Own SDK (engine + Capacitor binding) | Last-known-good web dir | WebView JS + native core | **V1** |
| **Lynx** | `.lynx.bundle` template [V] | Lynx SDK/engine version + PrimJS bytecode version + native module/element set [A] | Engine/native modules | Own SDK (engine + Lynx binding via `LynxTemplateProvider`) | Last-known-good template | `LynxViewClient.onReceived*Error`, `onFirstScreen`, perf callbacks [V] | **V1** (after POC 5) |
| **Native Android (Kotlin/Java)** | Config, SDUI, content, WebView content [V] | Schema version of the content/config contract | Any DEX/.so change | Own SDK (engine + "content" binding) | Last-known-good content set | Native core | **V1** |
| **Native iOS (Swift/ObjC)** | Config, SDUI, content, WK/JSC-interpreted content [V] | Schema version | Any Swift/ObjC change | Own SDK (engine + "content" binding) | Last-known-good content set | Native core | **V1** |
| **NativeScript** | JS bundle + app files [A] | — | Native | Possible later via engine | — | — | Not planned |
| **Expo Exact** | Contracts + `.ibc` for `ibex3` [V] | Its own schema-evolution checks [V] | Host binary changes [A] | Watch. Map onto its own delivery format at 1.0 | Built in | — | Watch |
| **Flutter** | Only via Shorebird engine fork [V] | — | Native, Flutter version | None (infeasible v1). Observability SDK only | — | Dart + native (V1 obs) | Obs V1 only |

---

## 5. Store compliance

Full quotes are in [01 §9.1](./01-frameworks-delta-policy.md#91-quoted-primary-texts-v).

| Update type | Apple App Store | Google Play | Enterprise iOS | Non-Play Android |
|---|---|---|---|---|
| (1) OTA JS / interpreted (RN/Expo, Hermes bytecode, Lynx templates, web layer) | **Restricted**: DPLA 3.3.1(B) conditions. Guideline 2.5.2 wording is stricter, so review risk remains [V/A]. 4.7 applies to mini-app style use. | **Restricted**: interpreter exemption, "must not allow potential violations" [V] | Restricted [A] | Not store-bound [A] |
| (2) Server-driven UI | **Permitted** [A]. 2.3.1 disclosure, 2.5.19 no hidden features | Permitted [A] | Permitted | Permitted |
| (3) Remote config / flags | **Permitted**, but flags must not unlock undisclosed dormant features (2.5.19) [V quote / A interpretation] | Permitted [A] | Permitted | Permitted |
| (4) Downloadable content | **Permitted**. 4.2.3(ii) size disclosure if needed at first launch [V] | Permitted [A] | Permitted | Permitted |
| (5) Native binary / executable code | **Prohibited** [V] | **Prohibited** outside Play [V] | Prohibited [A] | Not policy-bound. Android 14 read-only DCL [V]. **We still won't offer it** [P] |

**Product rules** [P]:
1. The device engine refuses anything that is not a signed interpreted bundle, web asset or data file. The manifest schema has no "native library" role.
2. We ship a reviewer-notes template (2.3.1), an SDK `PrivacyInfo.xcprivacy` (UserDefaults CA92.1, as expo-updates declares [V]), and a Play Data safety mapping.
3. Remote-config docs warn about 2.5.19.
4. Lynx and mini-app tenants get 4.7 guidance.

---

## 6. Competitor analysis

### 6.1 OTA

Full matrix and per-vendor notes: [02 §2](./02-competitors-security-cost.md#2-competitor-landscape-a2).

| Vendor | Frameworks | Diff | Signing | Self-host | Status / pricing (2026-12-22) [V] |
|---|---|---|---|---|---|
| MS CodePush OSS | RN | file-level zip diff | JWT RS256 | Yes (Azure-bound) | **Archived 2025-05-20** |
| Bitrise CodePush | RN + Expo | file + binary | free on all plans | No | Free to 100K MAU / 5 TB. 1M = $1,111/mo |
| Revopush | RN + Expo | ? | ? | Enterprise | 1M = $500/mo + egress |
| Codemagic Patch | RN | ? | yes | (search-surfaced) | Free to 100K, $99 per 100K |
| **Expo EAS Update** | Expo / RN+expo-updates | bsdiff | RSA, **Production/Enterprise only** | Protocol open, EAS hosted | 1M ≈ $2,083/mo (Enterprise) |
| Shorebird | Flutter | patch vs release | RSA, KMS default | **No** | 1M ≈ $6,600/mo |
| Ionic Appflow | Capacitor/Cordova | ? | ? | No | **No new sales. Access ends 2027-12-31** |
| Capgo | Capacitor | ? | RSA+AES construction | Backend AGPL-3.0 | 1M ≥ $249/mo, bandwidth unbilled |
| Capawesome | Capacitor | yes | yes | ? | 1M ≈ $1,009/mo |
| hot-updater | RN | bsdiff on Hermes | RSA-SHA256, KMS | Yes (single-tenant) | OSS. Server/console need attribution when hosted |
| Stallion | RN | patch updates | yes | On-prem plan | Pro $64/mo (100K) |
| Zepto Delta | RN | bsdiff | **MD5 only** | AWS SAM | OSS reference |

**Gaps we target** [P] ([02 §2.5](./02-competitors-security-cost.md#25-gaps-a-universal-multi-framework-platform-could-fill)):
- G1: one control plane across frameworks.
- G2: key rotation without a new binary.
- G3: freshness and anti-rollback.
- G4: signing on every tier.
- G5: multi-tenant self-host.
- G6: crash-aware auto-pause.
- G7: the Capacitor migration window.
- G8: embedded-base delta with fallback for every framework.
- G9: delivery in China and restricted networks.

### 6.2 Observability

Full matrix: [03 §3](./03-observability.md#3-competitor-matrix-b14).

| Vendor | Strength | Replay | OTA awareness | SDK license | Note |
|---|---|---|---|---|---|
| Sentry | Broadest mobile feature set | Screenshot + on-device mask | Update is a **tag**, not a release dimension [V] | MIT | Server FSL |
| Crashlytics | Free crashes/ANR | — | — | Apache-2.0 | No tracing or replay |
| Datadog RUM | RUM + replay (wireframe) | Wireframe | — | Apache-2.0 | Expensive at scale |
| Embrace | OTel-native mobile | Timeline [A] | — | Apache-2.0 | Pricing [A] |
| PostHog | Analytics + replay + errors | Screenshot | — | MIT | ClickHouse; self-hostable |
| bitdrift | On-device workflows | Enterprise | — | PolyForm Shield | No overages |
| BugSnag, Luciq, Grafana Faro | Errors/stability | — | — | various | Faro RN is private preview |

**Gaps** [P]:
1. Nobody ties release health to OTA identity *and* acts on it.
2. No vendor ships a Lynx SDK [A].
3. Triggered replay tied to OTA cohorts is under-served.

---

## 7. Zepto Delta source analysis (reference only)

Detail at pinned commits: [01 §3](./01-frameworks-delta-policy.md#3-zepto-delta-deep-dive-reference-only--we-are-not-forking-it), plus security notes in [02 §2.3](./02-competitors-security-cost.md#zepto-delta-research-reference-only-not-to-be-forked-or-reused).

| Area | What Delta does [V] | Weakness | Our approach [P] |
|---|---|---|---|
| Build | `react-native bundle` → `hermesc -base-bytecode <prev>` → bsdiff vs **every** LIVE/native base | O(N) patches per release; build needs AWS creds | Reimplement base-bytecode idea. Precompute top-N bases, rest on demand. Upload is a separate CI step |
| Baseline | Embedded store bundle uploaded as "native release" | Coupled to Gradle/Xcode build with cloud creds | `ota builds upload-baseline` after build, OIDC creds |
| Versioning | Manual `jsVersion` int; `%04d-%02d` key | **99 OTA releases per jsVersion** cap [A, by reading] | Opaque runtime ID (fingerprint) + UUID releases + monotonic seq per channel |
| Check API | `GET /check_update`, unauthenticated, CloudFront 7 d TTL, client-sent `bucket` and `iu` flag | Halt/rollback can take 7 days if invalidation fails; any client can opt into internal releases | Signed head doc, 30–60 s TTL; rollout salt per rollout; internal targeting via server-side allow-lists |
| Integrity | MD5 from same response as URL | No authenticity | SHA-256 in signed manifest; verify base and reconstructed result |
| Bucketing | murmur3 seeded by device's *current* version, 10 % granularity | Reshuffles after each install | Sticky per-rollout salt, 0–9999 cohort (0.01 %) |
| Install | bspatch → MD5 → `READY_TO_INSTALL` → next cold start; resumable temp manifest | No range/resume downloads; no relaunch re-verify | Keep resumable state machine; add HTTP range resume; verify at stage and on activation |
| Rollback | To embedded only; Android crash handler string-matches 4 Hermes errors; **no iOS** | JS errors at launch not handled | Launch health window on both OSes; rollback to last-known-good, then embedded |
| Admin | 8 Lambdas invoked directly via IAM | No tenants, RBAC, audit | Multi-tenant REST + RBAC + hash-chained audit |
| Privacy | Reads ANDROID_ID / IDFV; no privacy manifest in pod | Device ID collection | Random per-install ID, SDK privacy manifest |

---

## 8. Universal vs framework-specific components

| Layer | Universal [P] | Framework-specific [P] |
|---|---|---|
| Control plane | Orgs, teams, RBAC, projects, apps, environments, channels, API keys, billing, audit | — |
| Release model | Native builds, runtime IDs (opaque), releases, artifacts (typed roles), patches, deployments, rollouts, rollbacks, seq numbers | Metadata JSON validated against the adapter's registered JSON Schema |
| Build | Upload, content addressing, signing, validation (no native code, size limits) | Bundling command, runtime-ID derivation, embedded-bundle extraction, source maps (TS adapter plugin) |
| Patch | Generic bsdiff worker over bytes, base selection policy | Which artifact roles are diffable; Hermes base-bytecode compile hint (RN) |
| Distribution | Object store, CDN, signed URLs, purge, range requests | — |
| Device protocol | `native-v1` (our signed head doc + manifest) | **Expo facade** (Expo Updates v1 + bsdiff extension), served from the same release data |
| Device engine | Kotlin/Swift core: check, verify, download, patch, stage, select, health window, rollback, events, release identity | `HostBinding`: activation (RN bundle path, Lynx template bytes, Capacitor web dir, content dir), health signal, runtime ID at runtime |
| Telemetry | Ingest, release identity, OTA funnel, release health, evaluator | Framework error and health hooks in SDK facades |
| CLI | Auth, apps, releases, deploy, rollout, rollback, keys, devices | Adapter plugin package per framework |

---

## 9. Unified release identity

**Definition** [P]. Both modules (OTA and observability) use one identity, owned by Module A and read by Module B:

```
ReleaseIdentity = (app_id, platform)
                × native_build      (versionName/versionCode, CFBundleShortVersionString/CFBundleVersion)
                × runtime_id        (Expo runtimeVersion or our fingerprint)
                × ota_update        (release UUID or "embedded")
                × channel
                × rollout_cohort    (sticky bucket 0..9999, plus arm label: control | treatment@stepN)
```

| Design rule | Rationale |
|---|---|
| `release_key = xxhash64(app_id, platform, native_build, runtime_id, update_id or 'embedded', channel)`. **Cohort is a separate dimension column, not part of the key.** | Keeps key cardinality bounded (cohorts × releases would explode ClickHouse rollups). Cohort/arm is still filterable for the rollout evaluator. Extends note 03's key by adding `runtime_id` ([03 §8](./03-observability.md#8-storage-architecture-p)). |
| The full identity row lives in Postgres (`release_identity`) and is mirrored to a ClickHouse dictionary | Joins at query time without denormalising strings into every event |
| The device engine persists identity **before JS loads**. The observability core reads it through `ReleaseIdentityProvider` at process start | Native crashes in the first second are attributed correctly. Sentry's warning about late CodePush metadata shows the failure mode [V] ([03 §2.2](./03-observability.md#22-sdk-architecture-observed-in-source)) |
| For Expo (stock client), identity comes from `expo-updates` constants (`updateId`, `channel`, `runtimeVersion`, `isEmbeddedLaunch`, `isEmergencyLaunch`), as Sentry's `expoContextIntegration` reads them [V]. The cohort is computed server-side from `EAS-Client-ID` and echoed in a server-defined header | The Expo client has no cohort concept |
| Sentry-compatible export: `release = appId@nativeVersion+nativeBuild`, `dist = nativeBuild`, plus `ota.*` tags | Customers can tee to Sentry ([03 §13.1](./03-observability.md#131-shared-release-identity-p)) |
| "Resolved in OTA update U" is an issue state, and regressions are evaluated on (native_build, update seq ≥ U) | New workflow no competitor has ([03 §12](./03-observability.md#12-grouping-strategy-b1-b14-p)) |

---

## 10. Framework adapter architecture

### 10.1 Shape

```mermaid
flowchart TB
  subgraph Build["Build side (developer machine / CI)"]
    CLI["ota CLI core"] --> REG["Adapter registry (npm plugins)"]
    REG --> AEXPO["@ota/adapter-expo"]
    REG --> ARN["@ota/adapter-react-native"]
    REG --> ACAP["@ota/adapter-capacitor"]
    REG --> ALYNX["@ota/adapter-lynx"]
    REG --> ANAT["@ota/adapter-native-content"]
  end
  subgraph Backend["Universal backend (framework-agnostic)"]
    API["Control API: releases, artifacts(role), runtime_id(opaque), capabilities"]
    SCHEMA["Adapter descriptor registry: JSON Schema + capability flags (data, not code)"]
    DAPI["Device API: native-v1 protocol"]
    FACADE["Protocol facades: Expo Updates v1 (+bsdiff)"]
  end
  subgraph Device["Device side"]
    ENG["Shared native engine (Kotlin / Swift)"]
    HB1["RN HostBinding"]
    HB2["Lynx HostBinding"]
    HB3["Capacitor HostBinding"]
    HB4["Content HostBinding"]
    EXPOC["Stock expo-updates client (not ours)"]
  end
  AEXPO & ARN & ACAP & ALYNX & ANAT --> API
  API --> SCHEMA
  ENG --> DAPI
  HB1 & HB2 & HB3 & HB4 --> ENG
  EXPOC --> FACADE
  FACADE --> API
```

**How framework specifics stay out of the backend** [P]:
1. **Opaque compatibility.** `runtime_id` is a string compared for equality, never parsed. Each adapter derives it, the way hot-updater's `nativeCompatibilityKey` is opaque [V].
2. **Typed artifact roles.** `launch`, `asset`, `content`, `config`, `sdui-schema`. The backend knows only role, digest, size and diffability. There is no `native-lib` role, so policy is enforced by the schema.
3. **Adapter descriptors are data.** Each adapter registers a JSON Schema for its `metadata` blob and a capability set. The backend validates against the schema and never executes adapter code.
4. **Facades at the edge.** Expo-specific translation (manifest shape, multipart, `expo-signature`, `A-IM: bsdiff`, directives) lives in one device-API module that reads universal release rows. No Expo types leak into the domain model.
5. **Capability gates.** Server features check capability flags. For example, auto-rollback requires `rollback = 'last-known-good'` and `healthSignal != 'none'`.
6. **Conformance kit.** Every adapter must pass the same lifecycle test suite: check → verify → install → activate → health → rollback, plus tamper, replay and freeze cases.

### 10.2 Build-side contract (TypeScript) [P]

```ts
// @ota/adapter-api  (semver-versioned; CLI checks `otaAdapterApi` range)
export type Platform = 'ios' | 'android';
export type ArtifactRole = 'launch' | 'asset' | 'content' | 'config' | 'sdui-schema';
export type UpdateKind = 'interpreted-bundle' | 'web-assets' | 'content' | 'config' | 'sdui';

export interface AdapterCapabilities {
  updateKinds: UpdateKind[];
  deviceProtocol: 'native-v1' | 'expo-updates-v1';
  delta: { algorithm: 'bsdiff' | 'none'; diffableRoles: ArtifactRole[]; baseBytecodeHint?: boolean };
  signing: Array<'ed25519' | 'ecdsa-p256' | 'rsa-pkcs1v15-sha256'>;
  antiRollback: boolean;          // device enforces monotonic seq + expiry
  rollback: 'last-known-good' | 'embedded-only' | 'none';
  healthSignal: 'content-appeared' | 'first-screen' | 'custom' | 'none';
  activation: Array<'next-cold-start' | 'reload' | 'immediate'>;
  releaseIdentityBeforeJs: boolean;
}

export interface AdapterDescriptor {
  id: string;                      // 'expo' | 'react-native' | 'lynx' | 'capacitor' | 'native-content'
  version: string;
  capabilities: AdapterCapabilities;
  metadataSchema: object;          // JSON Schema registered with backend
}

export interface ArtifactFile { role: ArtifactRole; path: string; sha256: string; size: number; contentType: string }
export interface ArtifactSet { platform: Platform; runtimeId: string; files: ArtifactFile[]; metadata: Record<string, unknown> }
export interface DebugFile { kind: 'sourcemap' | 'hermes-sourcemap' | 'proguard' | 'dsym'; debugId?: string; path: string }

export interface FrameworkAdapter {
  descriptor: AdapterDescriptor;
  detect(projectDir: string): Promise<{ confidence: number; details: string }>;
  /** Returns a reviewable plan of native config edits; CLI applies only after confirmation. */
  planInit(ctx: AdapterContext, opts: InitOptions): Promise<InitPlan>;
  resolveRuntimeId(ctx: AdapterContext, platform: Platform): Promise<string>;
  resolveNativeBuild(ctx: AdapterContext, platform: Platform): Promise<{ version: string; build: string }>;
  /** Produces the OTA payload (no store binary). */
  build(ctx: AdapterContext, platform: Platform, opts: BuildOptions): Promise<{ artifacts: ArtifactSet; debugFiles: DebugFile[] }>;
  /** Extracts the bundle embedded in a store binary (.aab/.apk/.ipa/.xcarchive) as a patch base. */
  extractEmbedded(ctx: AdapterContext, binaryPath: string): Promise<ArtifactSet>;
  /** Static checks: no native code in payload, size limits, secret scan hints. */
  validate(set: ArtifactSet): Promise<ValidationReport>;
}
```

### 10.3 Device-side contract (Kotlin) [P]

```kotlin
/** Universal engine: one implementation, shared by all non-Expo adapters. */
interface UpdateEngine : ReleaseIdentityProvider {
    fun configure(config: EngineConfig, binding: HostBinding)
    /** Called synchronously at process start, before the framework runtime boots. */
    fun selectLaunch(): LaunchSelection           // verified update dir or embedded
    suspend fun check(trigger: CheckTrigger): CheckResult
    suspend fun download(update: UpdateDescriptor, progress: (Long, Long) -> Unit = { _, _ -> }): StageResult
    fun activate(mode: ActivationMode)            // NEXT_COLD_START | RELOAD
    fun reportHealthy()                           // binding calls after health signal + grace window
    fun reportLaunchFailure(cause: Throwable?)    // binding / crash handler
    fun rollback(target: RollbackTarget)          // LAST_KNOWN_GOOD | EMBEDDED
    val events: kotlinx.coroutines.flow.Flow<LifecycleEvent>  // check, download, verify, stage, activate, healthy, fail, rollback
}

/** Thin, framework-specific. RN, Lynx, Capacitor, native-content each provide one. */
interface HostBinding {
    val adapterId: String
    val supportedKinds: Set<UpdateKind>
    fun runtimeId(): String                       // must equal build-side resolveRuntimeId()
    fun embedded(): EmbeddedSet                   // digests of the bundle shipped in the APK/AAB
    fun apply(selection: LaunchSelection)         // RN: bundle file path; Lynx: TemplateBundle bytes; Capacitor: web dir
    fun installHealthSignals(reporter: HealthReporter) // e.g. RN content appeared, Lynx onFirstScreen
    fun reload(): Boolean = false                 // optional immediate reload
}
```

### 10.4 Device-side contract (Swift) [P]

```swift
public protocol UpdateEngine: ReleaseIdentityProvider {
    func configure(_ config: EngineConfig, binding: HostBinding)
    func selectLaunch() -> LaunchSelection
    func check(trigger: CheckTrigger) async throws -> CheckResult
    func download(_ update: UpdateDescriptor, progress: ((Int64, Int64) -> Void)?) async throws -> StageResult
    func activate(_ mode: ActivationMode)
    func reportHealthy()
    func reportLaunchFailure(_ error: Error?)
    func rollback(to target: RollbackTarget)
    var events: AsyncStream<LifecycleEvent> { get }
}

public protocol HostBinding: AnyObject {
    var adapterId: String { get }
    var supportedKinds: Set<UpdateKind> { get }
    func runtimeId() -> String
    func embedded() -> EmbeddedSet
    func apply(_ selection: LaunchSelection)       // RN: bundleURL (file URL); Lynx: loadTemplate data
    func installHealthSignals(_ reporter: HealthReporter)
    func reload() -> Bool
}
```

### 10.5 The Expo adapter is a protocol facade [P]

| Aspect | Design |
|---|---|
| Client | Stock `expo-updates` with `updates.url = https://u.<us>/expo/v1/<appId>/manifest`, `codeSigningCertificate` and `requestHeaders.expo-channel-name` [V] |
| Server | Facade reads universal `deployment` + `release` rows. It emits a `multipart/mixed` manifest (UUID, `runtimeVersion`, `launchAsset`, assets with Base64URL SHA-256) and a `rollBackToEmbedded` / `noUpdateAvailable` directive. `cache-control: private, max-age=0` [V] |
| Signing | RSA `rsa-v1_5-sha256` with an X.509 chain rooted in the embedded cert. This is the only algorithm the client implements [V]. Per-app RSA release key (tenant-held or KMS) |
| bsdiff | Honour `A-IM: bsdiff` + `Expo-Current-Update-ID`. Return `226`, `im: bsdiff`, `expo-base-update-id` [V, client source]. Fall back to full when the patch isn't meaningfully smaller |
| Rollout | Server-side bucketing on `EAS-Client-ID` with a per-rollout salt. Failed IDs come in via `Expo-Recent-Failed-Update-IDs` and feed telemetry |
| Limits vs `native-v1` | No device-enforced anti-rollback or freshness (not documented for the Expo client [A]), and key rotation needs a new runtime version [V]. Rollback is roll-forward-to-old-bits (republish as a new update ID) or a directive to embedded |
| Risk | Unspecified headers. Mitigate by pinning tested expo-updates versions in CI conformance tests ([01 §4.7](./01-frameworks-delta-policy.md#47-key-question-can-a-third-party-server-serve-stock-expo-updates-clients)) |

---

## 11. Backend architecture

**Bounded contexts** [P]. These are NestJS modules in one repo, with boundaries enforced by lint rules.

| Module | Responsibility | Store | Deployable |
|---|---|---|---|
| `identity` | Users, orgs, teams, memberships, SSO, PATs, OIDC federation | Postgres | control-api |
| `registry` | Projects, apps, platform targets, adapters, environments, channels | Postgres | control-api |
| `builds` | Native builds, runtime IDs, embedded baselines | Postgres + S3 | control-api |
| `releases` | Releases, artifacts, manifests, signatures, seq numbers | Postgres + S3 | control-api |
| `patching` | Base selection, bsdiff jobs, sandboxed | S3 | workers |
| `rollout` | Deployments, rollout steps, targeting, rollbacks, schedules | Postgres + Valkey | control-api + workers |
| `delivery` | Head docs, timestamp signing, CDN purge, URL signing | Valkey + KMS + CDN | device-api + workers |
| `device` | `/check`, Expo facade, lifecycle event intake | Valkey (read), ClickHouse (write via queue) | device-api |
| `telemetry` | OTA funnel and lifecycle aggregation | ClickHouse | workers |
| `obs-*` (Module B) | Ingest edge, processing, symbolication, issues, release health, evaluator, alerts | ClickHouse + Postgres + S3 | ingest-edge + obs-workers |
| `billing` | Subscriptions, usage metering (MAU, GB, events) | Postgres | control-api |
| `audit` | Hash-chained append-only log + WORM export | Postgres (separate schema) + S3 Object Lock | control-api |
| `webhooks` | Signed outbound events via egress proxy | Valkey/BullMQ | workers |

Event-driven inside the monolith [P]: a transactional outbox in Postgres feeds domain events (`release.finalized`, `deployment.changed`, `rollout.paused`) to BullMQ consumers: head-doc re-sign, purge, webhooks, alerts. Telemetry never goes through BullMQ ([02 §6.6](./02-competitors-security-cost.md#66-scale-engineering-notes)).

---

## 12. ER diagrams

### 12.1 Control plane and OTA (covers every A8 entity) [P]

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : has
  ORGANIZATION ||--o{ MEMBERSHIP : has
  ORGANIZATION ||--o{ TEAM : has
  TEAM ||--o{ TEAM_MEMBER : has
  USER ||--o{ TEAM_MEMBER : is
  ORGANIZATION ||--o{ PROJECT : owns
  ORGANIZATION ||--o| SUBSCRIPTION : billed_by
  SUBSCRIPTION }o--|| PLAN : on
  ORGANIZATION ||--o{ API_KEY : issues
  ORGANIZATION ||--o{ AUDIT_LOG : records
  PROJECT ||--o{ APP : contains
  PROJECT ||--o{ ENVIRONMENT : defines
  APP ||--o{ PLATFORM_TARGET : targets
  ADAPTER ||--o{ PLATFORM_TARGET : implements
  ENVIRONMENT ||--o{ CHANNEL : has
  APP ||--o{ CHANNEL : has
  PLATFORM_TARGET ||--o{ RUNTIME_VERSION : declares
  PLATFORM_TARGET ||--o{ NATIVE_BUILD : has
  RUNTIME_VERSION ||--o{ NATIVE_BUILD : compatible
  NATIVE_BUILD ||--o| ARTIFACT_SET : embeds
  PLATFORM_TARGET ||--o{ RELEASE : has
  RUNTIME_VERSION ||--o{ RELEASE : targets
  RELEASE ||--|| ARTIFACT_SET : contains
  ARTIFACT_SET ||--o{ ARTIFACT : lists
  ARTIFACT ||--o{ PATCH : target_of
  ARTIFACT ||--o{ PATCH : base_of
  RELEASE ||--o{ SIGNATURE : signed_by
  SIGNING_KEY ||--o{ SIGNATURE : makes
  APP ||--o{ SIGNING_KEY : owns
  RELEASE ||--o{ DEPLOYMENT : deployed_as
  CHANNEL ||--o{ DEPLOYMENT : receives
  DEPLOYMENT ||--o{ ROLLOUT : staged_by
  ROLLOUT ||--o{ ROLLOUT_STEP : has
  DEPLOYMENT ||--o{ ROLLBACK : reverted_by
  PLATFORM_TARGET ||--o{ DEVICE : installs
  DEVICE }o--o| RELEASE : runs
  DEVICE ||--o{ ANALYTICS_EVENT : emits
  RELEASE_IDENTITY ||--o{ ANALYTICS_EVENT : tags
  NATIVE_BUILD ||--o{ RELEASE_IDENTITY : part_of
  RELEASE ||--o{ RELEASE_IDENTITY : part_of
  CHANNEL ||--o{ RELEASE_IDENTITY : part_of

  ORGANIZATION { uuid id PK
    string slug
    string data_region }
  USER { uuid id PK
    string email
    bool mfa_enabled }
  MEMBERSHIP { uuid org_id FK
    uuid user_id FK
    string role }
  API_KEY { uuid id PK
    string scope
    string prefix
    timestamp expires_at }
  PROJECT { uuid id PK
    uuid org_id FK
    string name }
  APP { uuid id PK
    uuid project_id FK
    string bundle_id }
  PLATFORM_TARGET { uuid id PK
    uuid app_id FK
    string platform
    string adapter_id FK }
  ADAPTER { string id PK
    string api_version
    json capabilities
    json metadata_schema }
  ENVIRONMENT { uuid id PK
    string name
    bool protected }
  CHANNEL { uuid id PK
    uuid app_id FK
    uuid environment_id FK
    string name
    bigint head_seq }
  RUNTIME_VERSION { uuid id PK
    string runtime_id
    json fingerprint_sources }
  NATIVE_BUILD { uuid id PK
    string native_version
    string native_build
    uuid runtime_version_id FK }
  RELEASE { uuid id PK
    string status
    string message
    string git_sha
    json metadata }
  ARTIFACT_SET { uuid id PK
    string kind }
  ARTIFACT { uuid id PK
    string role
    string sha256
    bigint size
    bool diffable }
  PATCH { uuid id PK
    uuid base_artifact_id FK
    uuid target_artifact_id FK
    string algorithm
    string sha256
    bigint size }
  SIGNING_KEY { uuid id PK
    string keyid
    string alg
    string custody
    string state }
  SIGNATURE { uuid id PK
    string keyid
    string alg
    bytes sig }
  DEPLOYMENT { uuid id PK
    bigint seq
    string state
    timestamp expires_at }
  ROLLOUT { uuid id PK
    string salt
    string policy
    bool auto_pause }
  ROLLOUT_STEP { uuid id PK
    int percent_bp
    string gate_result }
  ROLLBACK { uuid id PK
    string mode
    string trigger
    uuid actor_id }
  DEVICE { uuid install_id PK
    string os_version
    timestamp last_seen }
  RELEASE_IDENTITY { bigint release_key PK
    string update_id_or_embedded }
  ANALYTICS_EVENT { uuid id PK
    string type
    int cohort
    timestamp ts }
  SUBSCRIPTION { uuid id PK
    string status }
  PLAN { string id PK
    json limits }
  AUDIT_LOG { bigint id PK
    string action
    bytes prev_hash }
  TEAM { uuid id PK
    string name }
  TEAM_MEMBER { uuid team_id FK
    uuid user_id FK }
```

Notes [P]:
- `ANALYTICS_EVENT` and `DEVICE` are physically in **ClickHouse** (high volume). The ER shows logical relations only. Postgres keeps aggregates and a `device` summary only where needed (debug inspection).
- A rollback is either a new `DEPLOYMENT` with a higher `seq` pointing at old content (roll-forward-to-old-bits) or a directive to embedded. It is never a decrease in seq (anti-rollback, T7 in [02 §4.3](./02-competitors-security-cost.md#43-stride-table)).
- `percent_bp` is basis points (0–10000), matching the 0–9999 cohort.

### 12.2 Observability entities and shared identity [P]

```mermaid
erDiagram
  PROJECT ||--o{ ISSUE : groups
  RELEASE_IDENTITY ||--o{ ERROR_EVENT : tags
  RELEASE_IDENTITY ||--o{ SESSION : tags
  RELEASE_IDENTITY ||--o{ SPAN : tags
  RELEASE_IDENTITY ||--o{ REPLAY : tags
  RELEASE_IDENTITY ||--o{ LOG_RECORD : tags
  ISSUE ||--o{ ERROR_EVENT : contains
  ISSUE }o--o| RELEASE : resolved_in
  ISSUE ||--o{ ISSUE_ASSIGNMENT : has
  ERROR_EVENT }o--o| REPLAY : linked
  SPAN }o--|| TRACE : belongs
  ERROR_EVENT }o--o| TRACE : in
  NATIVE_BUILD ||--o{ DEBUG_FILE : symbols
  RELEASE ||--o{ DEBUG_FILE : sourcemaps
  PROJECT ||--o{ ALERT_RULE : defines
  ALERT_RULE ||--o{ ALERT_INCIDENT : fires
  ROLLOUT_STEP ||--o{ HEALTH_EVALUATION : judged_by
  HEALTH_EVALUATION }o--o| ALERT_INCIDENT : raises
  PROJECT ||--o{ FEEDBACK : receives
  FEEDBACK }o--o| ERROR_EVENT : links
  FEEDBACK }o--o| REPLAY : links
  PROJECT ||--o{ SCRUB_RULE : applies
  PROJECT ||--o{ DELETION_REQUEST : handles
  PROJECT ||--o{ PRODUCT_EVENT : collects

  ISSUE { uuid id PK
    string fingerprint
    string status
    int grouping_config_version
    timestamp first_seen }
  ERROR_EVENT { uuid event_id PK
    uuid issue_id FK
    bigint release_key
    string level
    string s3_payload_key }
  SESSION { uuid sid PK
    bigint release_key
    string status
    int cohort
    string arm }
  SPAN { string span_id PK
    string trace_id
    string op
    float duration_ms }
  TRACE { string trace_id PK }
  REPLAY { uuid replay_id PK
    bigint release_key
    string s3_key
    string consent }
  LOG_RECORD { uuid id PK
    string severity
    string trace_id }
  DEBUG_FILE { string debug_id PK
    string kind
    string s3_key }
  ALERT_RULE { uuid id PK
    string type
    json threshold }
  ALERT_INCIDENT { uuid id PK
    string dedup_key
    string state }
  HEALTH_EVALUATION { uuid id PK
    string metric
    float p_value
    string decision }
  FEEDBACK { uuid id PK
    string message }
  ISSUE_ASSIGNMENT { uuid issue_id FK
    uuid assignee_id }
  SCRUB_RULE { uuid id PK
    string pattern }
  DELETION_REQUEST { uuid id PK
    string subject_hash
    string state }
  PRODUCT_EVENT { uuid id PK
    string name
    string anonymous_id }
  RELEASE_IDENTITY { bigint release_key PK }
  RELEASE { uuid id PK }
  NATIVE_BUILD { uuid id PK }
  ROLLOUT_STEP { uuid id PK }
  PROJECT { uuid id PK }
```

Physical placement follows [03 §8](./03-observability.md#8-storage-architecture-p): events, sessions, spans, logs, replay index and product events go to ClickHouse; issues, rules, incidents, evaluations and feedback go to Postgres; payloads, replay media and debug files go to S3.

---

## 13. Infrastructure diagram

```mermaid
flowchart LR
  subgraph Clients
    DEV["Developer / CI<br/>ota CLI + adapters<br/>OIDC federation"]
    DASH["Dashboard (Next.js)"]
    APPS["Devices<br/>native engine / stock expo-updates<br/>observability SDK"]
  end
  subgraph Edge["Edge"]
    CDN["CDN (CloudFront v1, Bunny / R2 tier)<br/>immutable artifacts, head docs 30-60s"]
    WAF["WAF + rate limits"]
  end
  subgraph Region["Primary region cell (Multi-AZ)"]
    ALB["ALB"]
    CAPI["control-api<br/>NestJS/Fastify"]
    DAPI["device-api<br/>native-v1 + Expo facade"]
    WRK["workers (BullMQ)<br/>patching (sandboxed), signing, purge, webhooks, telemetry rollups"]
    ING["ingest-edge (obs)<br/>auth, quotas, scrub, sampling"]
    OBW["obs workers<br/>process, symbolicate, group, evaluator"]
    PG[("PostgreSQL + RLS<br/>system of record")]
    VK[("Valkey<br/>cache, BullMQ, quotas")]
    Q[("SQS / PG outbox<br/>later Kafka/Redpanda")]
    CH[("ClickHouse Cloud<br/>events, sessions, spans, logs")]
    S3[("S3<br/>artifacts (content-addressed), payloads, replays, debug files")]
    KMS["KMS<br/>timestamp key, Mode B release keys"]
    EGR["Egress proxy<br/>webhooks / alerts"]
  end
  ROOT["Offline root keys<br/>3-of-5 HSM ceremony"]
  S3R[("S3 cross-region replica<br/>artifacts + manifests")]
  DEV --> ALB
  DASH --> ALB
  ALB --> CAPI
  APPS -->|check / manifest| WAF --> CDN --> DAPI
  APPS -->|artifacts| CDN --> S3
  APPS -->|telemetry| WAF --> ING
  DAPI --> VK
  DAPI --> PG
  DAPI --> Q
  CAPI --> PG
  CAPI --> VK
  CAPI --> S3
  WRK --> VK
  WRK --> S3
  WRK --> PG
  WRK --> KMS
  ING --> Q
  ING --> S3
  Q --> OBW --> CH
  OBW --> PG
  OBW -->|pause request| CAPI
  WRK --> EGR
  OBW --> EGR
  ROOT -.->|delegation| KMS
  S3 -.-> S3R
```

Scale-out path [P]: split device-api onto edge workers (Cloudflare Workers / Lambda@Edge) at more than 1M devices; add Kafka/Redpanda at about 100M events/month; add regional cells (EU, IN, US) for residency; use EKS only for the self-hosted Helm distribution ([02 §5.7](./02-competitors-security-cost.md#57-compute-and-orchestration)).

---

## 14. Sequence diagrams

### 14.1 Publish [P]

```mermaid
sequenceDiagram
  autonumber
  participant Dev as Developer / CI
  participant CLI as ota CLI + adapter
  participant API as control-api
  participant S3 as Object storage
  participant W as Workers
  participant K as Release key (tenant HSM or KMS)
  participant TS as Timestamp signer (KMS)
  participant CDN as CDN
  Dev->>CLI: ota release create --platform all --channel staging
  CLI->>CLI: adapter.resolveRuntimeId and build (bundle, Hermes base-bytecode hint)
  CLI->>CLI: adapter.validate (no native code, sizes, secret scan)
  CLI->>API: POST /v1/apps/:app/releases (draft, digests, runtimeId, Idempotency-Key)
  API-->>CLI: presigned PUT URLs for missing digests only
  CLI->>S3: PUT sha256/<digest> (content-addressed)
  CLI->>API: POST /v1/releases/:id/finalize
  API->>W: job validate + generate patches vs top-N bases
  W->>S3: GET bases, write patches (sandboxed bsdiff)
  W->>API: canonical manifest bytes (artifacts, patches, runtime, seq, expiry)
  API-->>CLI: manifest to sign
  CLI->>K: sign manifest (sign-cmd or KMS, keyid + alg)
  CLI->>API: POST /v1/releases/:id/signatures
  Dev->>CLI: ota deploy <release> --channel production --rollout 1
  CLI->>API: POST /v1/channels/:ch/deployments (seq = head+1, rollout plan)
  API->>TS: sign head doc (latest seq, rollout bp, salt, expires)
  API->>CDN: purge head doc key
  API-->>Dev: deployment live, audit entry written, webhook emitted
```

### 14.2 Device check, install, health, rollback (native-v1 engine) [P]

```mermaid
sequenceDiagram
  autonumber
  participant H as Host app (RN / Lynx / Capacitor / native)
  participant E as Native engine
  participant D as Disk (verified store)
  participant C as CDN / device-api
  participant T as Telemetry ingest
  H->>E: process start: selectLaunch()
  E->>D: last verified update for current native build + runtimeId?
  alt pending update staged and not yet failed
    D-->>E: staged update U (re-verify digest)
    E-->>H: apply(U), start health window
  else
    E-->>H: apply(last-known-good or embedded)
  end
  E->>E: persist ReleaseIdentity before framework boots
  H->>E: health signal (content appeared / first screen) + grace period
  alt healthy within window
    E->>D: mark U as last-known-good
    E->>T: event activated + healthy
  else crash or fatal error before signal
    E->>D: mark U failed, restore last-known-good or embedded
    E->>T: event rollback (reason, U, previous)
  end
  H->>E: check (on launch / resume, jittered)
  E->>C: GET head doc (app, channel, runtimeId, platform)
  C-->>E: signed head doc (seq, rollout bp, salt, expires, manifest ref)
  E->>E: verify chain to pinned roots, expiry, seq > stored seq
  E->>E: cohort = hash(installId, salt) mod 10000, compare with rollout bp
  opt eligible and newer
    E->>C: GET signed manifest, then patch (base digest = current) or full artifact (HTTP range resume)
    E->>E: verify patch base digest, bspatch, verify reconstructed SHA-256 against manifest
    alt patch fails
      E->>C: GET full artifact, verify SHA-256
    end
    E->>D: stage U (read-only files), store seq
    E->>T: events download, verify, staged
  end
  opt directive rollback in head doc
    E->>D: schedule rollback target for next launch
  end
```

### 14.3 Auto-pause on release health [P]

The statistics follow [03 §13.3](./03-observability.md#133-auto-pause--rollback-statistics-p).

```mermaid
sequenceDiagram
  autonumber
  participant SDK as Devices (SDK)
  participant ING as Ingest edge
  participant CH as ClickHouse
  participant EV as Rollout evaluator (every 5 min)
  participant API as control-api (rollout)
  participant TS as Timestamp signer
  participant CDN as CDN
  participant N as Alerts (Slack, PagerDuty, email)
  SDK->>ING: sessions, crashes, OTA lifecycle (release_key, cohort, arm)
  ING->>CH: insert after scrub and quota
  EV->>CH: per arm: crashed sessions, ANR, fatal hangs, install failures, TTID p75
  EV->>EV: guards: min exposure, per-device cap, concentration, attribution, reporting lag, Holm-Bonferroni
  alt emergency fast path (boot loop on 1 percent or more, 50 devices or more)
    EV->>API: POST rollout pause (reason emergency)
  else sequential p below 0.01 and all guards pass
    EV->>API: POST rollout pause (evidence)
  else pass
    EV->>API: advance step if policy is auto-advance
  end
  API->>TS: re-sign head doc with frozen rollout bp
  API->>CDN: purge head doc
  API->>N: notify with evidence link (Wilson intervals, top new issues)
  opt p below 0.001 and supportsSafeRollback and tenant autoRollback
    API->>API: create rollback deployment (seq+1 pointing at previous content)
    API->>TS: sign and publish
  end
  Note over API: Never auto-resume. A human or a passing second window resumes.
```

---

## 15. API design

Conventions [P]:
- REST + JSON. Versioned `/v1`. Cursor pagination. `ETag`/`If-Match` on mutable resources. `Idempotency-Key` on POSTs that create releases or deployments.
- Errors follow RFC 9457 problem+json [A: standard named, not re-fetched].
- The tenant comes from the token, never the body.
- Auth: OIDC/SSO sessions (dashboard), PATs, and short-lived scoped tokens from CI OIDC federation (`app:env:action` scopes).

### 15.1 Control plane (`https://api.<host>/v1`)

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/oidc/exchange` (CI token → scoped token) · `GET /me` |
| Orgs & teams | `GET/POST /orgs` · `GET/PATCH /orgs/:org` · `GET/POST /orgs/:org/members` · `GET/POST /orgs/:org/teams` · `GET /orgs/:org/audit-log` |
| Projects & apps | `GET/POST /orgs/:org/projects` · `GET/POST /projects/:p/apps` · `GET/POST /apps/:app/platforms` (`{platform, adapterId}`) |
| Environments & channels | `GET/POST /projects/:p/environments` · `GET/POST /apps/:app/channels` · `PATCH /channels/:ch` (protected, approvers) |
| Builds | `POST /platforms/:pt/native-builds` (`{nativeVersion, nativeBuild, runtimeId, fingerprintSources}`) · `POST /native-builds/:id/baseline` (embedded artifact set) · `GET /platforms/:pt/runtimes` |
| Releases | `POST /apps/:app/releases` (draft → upload URLs) · `POST /releases/:id/finalize` · `GET /releases/:id/manifest` (canonical bytes) · `POST /releases/:id/signatures` · `GET /apps/:app/releases?runtimeId=&status=` · `GET /releases/:id` |
| Deployments & rollout | `POST /channels/:ch/deployments` (`{releaseId, rollout:{steps:[1,5,25,100], autoAdvance, autoPause, autoRollback}}`) · `POST /deployments/:id/rollout:set` · `:pause` · `:resume` · `POST /channels/:ch/rollbacks` (`{mode: "previous" or "embedded" or "release", releaseId?}`) · `POST /deployments/:id/approvals` |
| Keys | `GET/POST /apps/:app/signing-keys` (register public key, Mode A) · `POST /signing-keys/:id:rotate` · `:revoke` |
| Devices | `GET /apps/:app/devices?installId=` · `GET /devices/:installId/timeline` |
| Analytics & health | `GET /deployments/:id/funnel` · `GET /releases/:id/health?arm=` · `GET /apps/:app/distribution` |
| Debug files | `POST /projects/:p/debug-files` (presigned, by debug ID) |
| Integrations | `GET/POST /orgs/:org/webhooks` · `GET/POST /projects/:p/alert-rules` |
| Billing | `GET /orgs/:org/subscription` · `GET /orgs/:org/usage` |

Webhook events [P]: `release.finalized`, `deployment.created`, `rollout.advanced`, `rollout.paused`, `rollback.created`, `health.regression`, `key.rotated`. HMAC-signed and delivered through the egress proxy.

### 15.2 Device API (`https://u.<host>`)

| Endpoint | Purpose | Caching |
|---|---|---|
| `GET /d/v1/apps/:appId/channels/:channel/runtimes/:runtimeId/:platform/head` | Signed head doc: `{seq, deployments:[{releaseId, manifestUrl, rolloutBp, salt}], directive?, expires, sig}` | CDN 30–60 s, keyed by path (client-side bucketing) |
| `GET /d/v1/manifests/:releaseId` | Signed release manifest | immutable |
| `GET /a/sha256/:digest` · `GET /a/patch/:base/:target` | Artifacts and patches | immutable, range requests |
| `POST /d/v1/check` | Uncached path for per-device targeting rules (V1) | none |
| `POST /d/v1/events` | Batched OTA lifecycle events with monotonic counter (dedup) | none |
| `GET /expo/v1/:appId/manifest` | **Expo facade**: Expo Updates v1 multipart, bsdiff extension | `private, max-age=0` [V spec] |
| `GET /expo/v1/:appId/assets/:digest` | Expo assets | immutable |

Signed manifest (native-v1) sketch [P]:

```json
{
  "v": 1, "app": "com.acme.shop", "platform": "android", "channel": "production",
  "runtimeId": "fp:9b1c…", "releaseId": "0f6e…", "seq": 42,
  "expires": "2026-12-25T00:00:00Z",
  "artifacts": [{"role": "launch", "sha256": "…", "size": 3012334, "url": "/a/sha256/…"}],
  "patches": [{"baseSha256": "…", "targetSha256": "…", "sha256": "…", "size": 712001, "algorithm": "bsdiff"}],
  "limits": {"maxUncompressed": 52428800},
  "signatures": [{"keyid": "app-acme-rel-2026q4", "alg": "ed25519", "sig": "…"}]
}
```

### 15.3 Observability ingest (`https://i.<region>.<host>`)

`POST /v1/traces|logs|metrics` (OTLP/HTTP protobuf, gzip) · `POST /i/v1/crash` (envelope + attachments) · `POST /i/v1/replay` · `POST /i/v1/sessions` · `POST /i/v1/feedback`. Auth is by public write-only DSN. Responses are 200 / 413 / 429 with `Retry-After` ([03 §7.2](./03-observability.md#72-proposed-pipeline-p)).

---

## 16. SDK architecture

### 16.1 OTA device engine [P]

| Concern | Design |
|---|---|
| Language | Kotlin (Android, minSdk aligned with RN) and Swift (iOS 15+ [A]). Shared spec + test vectors, not shared code |
| Storage | `files/ota/<runtimeId>/<releaseId>/`, files chmod read-only (Android 14 DCL rule [V]); state DB (small SQLite/JSON) with a resumable state machine |
| Verification | Pinned root key set (platform root + app root pair). Verify chain, expiry (with server time hint and generous skew, never brick), seq > stored. SHA-256 of every file. Base digest before patch, reconstructed digest after |
| Crypto | Ed25519 via CryptoKit (iOS 13+ [V]). Android API 33+ `Signature("Ed25519")` [V], with a bundled audited implementation below 33 (POC decides, or P-256 fallback) |
| Network | Range-resumable downloads, exponential backoff, Wi-Fi-only option, jittered checks, host-injectable HTTP client |
| Activation | Next cold start by default. Optional `reload()` when the binding supports it |
| Health | Binding-specific signal + grace window (default: content appeared + 10 s without fatal error, aligned with Expo's 10 s [V]). Rollback to last-known-good, then embedded. A boot-loop counter forces embedded after 2 failed launches |
| Telemetry | Lifecycle events with release identity. Offline queue shared with the observability core when present |
| Privacy | Random install ID, no device identifiers, `PrivacyInfo.xcprivacy`, Data safety mapping |
| JS facade (RN) | TurboModule, or a Nitro binding (decide in POC 1): `checkForUpdate`, `download`, `reload`, `getReleaseIdentity`, typed events |

### 16.2 Observability SDK

Taken from [03 §6](./03-observability.md#6-sdk-architecture-b11-b14).
- A thin JS/Lynx facade over a native core that owns persistence, crash handlers, watchdogs, replay, sessions and the disk queue.
- `ReleaseIdentityProvider` is implemented by the OTA engine.
- The unified API covers `initialize, captureException, captureMessage, captureEvent, identifyUser, addBreadcrumb, setTag, setContext, startTransaction, startSpan, trackScreen, reportFullyDisplayed, trackEvent, startSessionReplay, stopSessionReplay, setConsent, getReleaseIdentity, flush`. TypeScript, Kotlin and Swift sketches are in note 03.
- Budgets [P]: under 5 ms main-thread init, under 5 MB idle memory, a 10 MB / 72 h disk queue.

**Packaging** [P]: `@ota/react-native` (engine + RN binding + optional obs facade), `com.<us>:ota-engine` / `ota-content` / `obs-core` (Maven), `OTAEngine` / `OTAObservability` (SPM + CocoaPods), `@ota/capacitor`, `@ota/lynx`. Expo needs no OTA package. It gets an optional config plugin for the observability SDK and channel headers.

---

## 17. CLI architecture and workflows

### 17.1 Decision: one universal CLI with adapter plugins, monorepo of independently versioned packages [P]

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Universal `ota` CLI + adapter plugins (npm)** | One DX and one auth/config model. Adapters ship on their own cadence. Third parties can add adapters | Plugin API versioning discipline | **Chosen** |
| Separate CLI per framework | Simple per team | Fragmented DX, defeats the "one platform" vision | ✘ |
| Monolithic CLI with all adapters built in | No plugin loading | Big install, couples release cadence to every framework | ✘ |

Repo layout [P]: pnpm + changesets monorepo with `packages/cli`, `packages/adapter-api`, `packages/adapter-{expo,react-native,capacitor,lynx,native-content}`, `packages/sdk-*`. Native SDKs live in the same repo with their own Gradle/SPM release pipelines. Every package is published from CI with provenance (SLSA L3, npm provenance) ([02 T21](./02-competitors-security-cost.md#43-stride-table)).

Plugin model [P]:
- `ota.config.ts` declares `adapters: ['@ota/adapter-expo']`. The CLI resolves each plugin, checks `peerDependencies['@ota/adapter-api']`, and calls `detect()` when none is configured.
- Plugins are in-process Node modules from the project's lockfile, so they are as trusted as the project itself.
- The CLI never downloads plugins implicitly.

### 17.2 Command tree [P]

```
ota
├── login | logout | whoami
├── init [--framework auto|expo|react-native|capacitor|lynx|android|ios]   # writes ota.config.ts, prints native config plan
├── orgs list|switch
├── projects create|list
├── apps create|list|show
├── platforms add <ios|android> --adapter <id>
├── env list|create
├── channels list|create|protect
├── builds
│   ├── register   --platform --binary <aab|apk|ipa|xcarchive>      # native build + runtimeId
│   ├── upload-baseline                                             # embedded bundle as patch base
│   └── list
├── runtime resolve|diff                                            # fingerprint inspection
├── release
│   ├── create  [--platform] [--message] [--sign-cmd|--kms]         # build + validate + upload + sign
│   ├── list | show <id>
│   └── promote <id> --to <channel>
├── deploy <releaseId> --channel <ch> [--rollout 1,5,25,100] [--auto-pause]
├── rollout set <pct> | pause | resume | plan  --channel <ch>
├── rollback --channel <ch> [--to <releaseId> | --embedded]
├── keys generate|register|rotate|revoke|list
├── devices list | inspect <installId>
├── health <releaseId> [--arm treatment|control]
├── debug-files upload
├── ci setup github|gitlab|bitrise                                  # OIDC trust + workflow template
├── doctor
└── plugins list|add|remove
```

### 17.3 Workflows [P]

**Expo (protocol facade, no OTA SDK):**
```bash
npm i -g @ota/cli && ota login
ota init --framework expo                 # adds updates.url, codeSigningCertificate, expo-channel-name to app config (shown as a plan)
ota keys generate --alg rsa --app shop    # Expo client only supports rsa-v1_5-sha256
npx expo prebuild && eas build ...        # or local build; any build path works
ota builds register --binary app.aab && ota builds upload-baseline
ota release create --platform all -m "fix cart"      # wraps `npx expo export`, uploads assets, signs manifest
ota deploy <id> --channel production --rollout 1,10,50,100 --auto-pause
```

**React Native bare (own engine):**
```bash
ota init --framework react-native         # adds @ota/react-native, prints MainApplication/AppDelegate bundle-URL hook diff
cd ios && pod install
ota keys generate --alg ed25519           # app root pair pinned at build time
./gradlew bundleRelease && ota builds register --binary app-release.aab && ota builds upload-baseline
ota release create --platform android     # react-native bundle + hermesc (-base-bytecode hint) + bsdiff candidates
ota deploy <id> --channel staging && ota rollout set 100 --channel staging
```

**Kotlin native (content / config / SDUI only):**
```bash
ota init --framework android              # adds com.<us>:ota-content, declares content schema version
ota release create --platform android --content ./content --config ./config.json --sdui ./screens
# payload validated: JSON / images / fonts / SDUI schema only; DEX/.so rejected
ota deploy <id> --channel production --rollout 5
```

**Swift native (content / config / SDUI only):**
```bash
ota init --framework ios                  # SPM package OTAEngine + OTAContent; Info.plist root keys
ota release create --platform ios --content ./Content --sdui ./screens
ota deploy <id> --channel production
```

**Lynx (template bundle, after POC 5):**
```bash
ota init --framework lynx                 # registers LynxTemplateProvider binding on iOS/Android hosts
ota release create --platform all         # runs Rspeedy build, collects .lynx.bundle, runtimeId = engine + module set
ota deploy <id> --channel beta --rollout 10
```

---

## 18. Security and threat model

Detail: [02 §3–4](./02-competitors-security-cost.md#3-security-foundations-a6) (STRIDE T1–T22, attack tree, key hierarchy).

**Why MD5 is not enough** [V/A]: MD5 collision resistance is broken (RFC 6151). More fundamentally, a hash delivered in the same response as the artifact authenticates nothing. Anyone who can swap the artifact can swap the hash. Authenticity needs a signature by a key the attacker doesn't hold, verified against a key pinned in the binary.

| Attack path | Primary control [P] |
|---|---|
| Stolen CI token publishes | OIDC short-lived scoped tokens. Signing separate from upload (Mode A tenant-held key). Protected channels with second approver |
| Storage/CDN tampering, mix-and-match | Content-addressed artifacts. Signed manifest binds every digest and size |
| Rollback / freeze / fast-forward | Monotonic seq per channel+runtime. Signed short expiry on head doc (24–72 h [A]). Server validates +1 increments. Root-signed recovery |
| Control-plane insider | Tenant-held keys (we cannot sign). KMS policy + 2-person approval for Mode B. Offline 3-of-5 root |
| Cross-tenant | Tenant from token. Repository layer requires `tenant_id`. Postgres RLS with `FORCE ROW LEVEL SECURITY` and a non-owner role [V]. Cross-tenant tests |
| Malicious upload exploits worker | Sandboxed patch workers (no network but storage, read-only FS, quotas). Fuzzed bspatch/zip |
| Telemetry poisoning causing false pause | Rate limits per install/IP, guards (per-device cap, concentration, min exposure). Optional App Attest / Play Integrity (enterprise) |
| Native code smuggling / review bypass | No native role in the schema. Engine loads only interpreted content (T22) |
| Supply chain of our SDK/CLI | SLSA L3 provenance, Sigstore for our artifacts, hardware 2FA |

**Key hierarchy** [P]: the platform root (offline, threshold) delegates to the timestamp/snapshot key (KMS, 30–90 d) and to per-app app-root pairs (active + pre-rotated next, both pinned in the binary). App roots delegate to per-app+environment release keys (tenant-held or KMS). Rotation needs no new binary while either pinned app-root key survives. **Adapter caveat:** the Expo facade uses Expo's RSA X.509 scheme, so its rotation needs a new runtime version [V].

---

## 19. Dashboard information architecture

```
Org switcher ─┬─ Overview (all projects: active devices, releases in flight, health alerts, usage vs plan)
              ├─ Projects
              │   └─ Project
              │       ├─ Overview (per app/platform: adoption, crash-free, open rollouts)
              │       ├─ Apps
              │       │   └─ App ─┬─ Platforms (ios/android, adapter, capabilities badge)
              │       │           ├─ Native builds & runtimes (compat matrix, baselines)
              │       │           ├─ Releases ── Release view (below)
              │       │           ├─ Deployments (timeline by channel, seq history)
              │       │           ├─ Channels (env mapping, protection, approvers)
              │       │           ├─ Rollbacks (history, trigger, actor/evaluator)
              │       │           ├─ Devices (search by installId, timeline, current identity)
              │       │           └─ Analytics (version distribution, OTA funnel, download success, patch vs full ratio)
              │       ├─ Environments
              │       ├─ Observability ─┬─ Issues (grouped, "resolved in OTA U", assignment)
              │       │                 ├─ Release health (per release_key, arms)
              │       │                 ├─ Performance (app start, TTID/TTFD, frames, HTTP) [V1]
              │       │                 ├─ Replays [V1] · Logs [V1] · Traces [V1]
              │       │                 ├─ Feedback [Ent] · Product analytics [Ent]
              │       │                 └─ Alerts (rules, incidents, routing)
              │       └─ Settings (debug files, scrub rules, retention, consent defaults)
              ├─ Signing keys (per app: roots, release keys, custody, rotation)
              ├─ API keys & CI (OIDC trusts, PATs, scopes)
              ├─ Team (members, teams, roles, SSO/SCIM [Ent])
              ├─ Audit log
              ├─ Billing (plan, usage: MAU, GB, events, replays)
              └─ Org settings (data region, integrations, webhooks)
```

**Release view** [P]:

| Panel | Contents |
|---|---|
| Header | Release ID, message, git SHA, author/CI run, adapter, signed-by keyid + custody badge, status (draft / finalized / deploying / paused / rolled back) |
| Compatibility | Runtime ID, list of compatible native builds (version/build, install base per build), incompatible builds hidden with count |
| Targeting & rollout | Channel(s), current rollout % with step plan, auto-advance/pause/rollback switches, cohort salt, approvals, next evaluation time |
| Size | Full bundle size, patch sizes per base (top-N), expected average bytes per device, patch hit rate |
| Funnel | Eligible → checked → downloaded → verified → staged → activated → healthy, with failure reasons (signature, digest, disk, network) |
| Health (treatment vs control) | Crash-free sessions/users with Wilson intervals, ANR / fatal-hang rate, JS errors per session, TTID p75, new issues first seen on this release, sequential test status and guard checklist |
| Devices | Active devices on release, by OS/device model, concentration warnings |
| Actions | Advance, set %, pause, resume, rollback (to previous or embedded; disabled with tooltip when adapter capability forbids), promote to channel |
| Audit | Every change with actor and evidence link |

---

## 20. Cost and scale (OTA + observability combined)

### 20.1 Assumptions restated

| Domain | Assumption | Source |
|---|---|---|
| OTA | 90 checks/device/month, 1 KB check response, 4 releases/month, 0.9 adoption → 3.6 downloads/device/month | [A] [02 §6.1](./02-competitors-security-cost.md#61-assumptions-all-a-unless-marked) |
| OTA | 3 MB full update, 0.75 MB patch (25 %), 10 % full fallback → 0.975 MB effective | [A], vendor claims [V] |
| OTA | Core infra sizing: Fargate ARM, RDS Postgres, ElastiCache Valkey, ALB, on-demand us-east-1 | [V prices, P sizing] [02 §6.4](./02-competitors-security-cost.md#64-core-platform-cost-compute-db-cache-lb-p-sizing-v-unit-prices) |
| OTA | Delivery: CloudFront PAYG (egress + HTTPS requests) or Bunny Volume ($0.005/GB, no request fees) | [V] [02 §5.6](./02-competitors-security-cost.md#56-cdn) |
| Obs | **Mapping devices → telemetry tier [A, this report]:** 100 events/device/month after sampling (≈10 sessions × 10 events; 5 % errors, 80 % spans, 15 % logs/session updates), 10 % replay sampling (1 replay/device/month, 2.1 MB each), 90-day retention. 10K→S (1M events), 100K→M (10M), 1M→L (100M), 10M→XL (1B). 1K devices pays the S floor | Mapping [A]; tier costs [03 §17.2](./03-observability.md#172-our-infrastructure-cost-usdmonth-us-east-1) |
| Obs | ClickHouse Cloud, Fargate ingest/symbolication, MSK at L/XL, S3 with **compacted** PUTs | [V prices, A sizing] |
| Excluded | NAT, CloudWatch, backups beyond free allocation, Savings Plans, staff, support, dashboards egress, Postgres for obs metadata (shared with OTA RDS) | [A] |
| Caveat | If OTA lifecycle events (≈50/device/month) are ingested raw rather than pre-aggregated on device, event volume rises ~50 %. ClickHouse cost barely changes at S/M (fixed minimum) and rises roughly 30–50 % at L/XL [A] | — |

### 20.2 Combined monthly cost per scale (USD, us-east-1)

| Devices | Obs tier | OTA core | OTA delivery: CloudFront PAYG, delta | OTA delivery: Bunny Volume, delta | Observability (compacted) | **Total (CloudFront)** | **Total (Bunny)** | ≈ per device (CloudFront) |
|---|---|---|---|---|---|---|---|---|
| 1K | S floor | $148 | $0 | $1 | $277 | **$425** | **$426** | $0.43 |
| 10K | S | $148 | $0 | $1 | $277 | **$425** | **$426** | $0.043 |
| 100K | M | $296 | $0 | $2 | $291 | **$587** | **$589** | $0.0059 |
| 1M | L | $695 | $308 | $18 | $1,738 | **$2,741** | **$2,451** | $0.0027 |
| 10M | XL | $2,243 | $3,807 | $180 | $6,438 | **$12,488** | **$8,861** | $0.0012 |

Arithmetic: delivery = egress + requests from [02 §6.3](./02-competitors-security-cost.md#63-egress-cost-by-provider-usdmonth). At 1M: $221 + $87. At 10M: $2,845 + $962. With **full bundles** instead of delta, OTA delivery on CloudFront would be $923 (1M) and $8,461 (10M), so totals would be $3,356 and $17,142.

**Market reference at 1M devices** [V list prices, A arithmetic]: Expo EAS Enterprise ≈ $2,083 plus Sentry Team at the L tier ≈ $3,474 comes to ≈ $5.6K/month. Our infrastructure cost is ≈ $2.5–2.7K before staff, support and margin.

**Levers** [A]:
1. Delta patching (−67 % download egress).
2. A cheaper CDN tier (10–20× per GB).
3. Edge caching of head docs (origin RPS drops from 347 average at 10M to roughly distinct keys ÷ TTL).
4. Replay retention 90 → 30 days (−$960/month at XL).
5. Compacted S3 PUTs (−$3.2K/month at XL).
6. A shared multi-tenant ClickHouse for free tiers.

**Scale engineering** [P]: staged rollouts and jittered checks against update storms; Valkey/edge-served checks; BullMQ only for low-volume high-value jobs; single region + Multi-AZ + cross-region artifact replication in v1. If the API is down, devices keep running their current verified bundle, so an OTA outage never becomes an app outage ([02 §6.6](./02-competitors-security-cost.md#66-scale-engineering-notes)).

---

## 21. Differentiation classification

| Feature | Class [P] | Notes |
|---|---|---|
| Universal framework support | **MVP** (Expo + bare RN) → **V1** (Capacitor, Lynx, native content) | Each framework claimed only after its POC validates the lifecycle |
| Delta patching (bsdiff, embedded baseline) | **MVP** (RN + Expo) | G8 |
| Automatic full-bundle fallback | **MVP** | Base/result digest checks |
| Signing on every tier + anti-rollback + freshness | **MVP** | G3, G4. Cheap to add |
| Tenant-held release keys (`--sign-cmd`) | **MVP** | Shorebird-style pattern [V] |
| Key rotation without new binary | **V1** | Pre-rotated app-root pair (G2) |
| Staged rollouts (manual steps) | **MVP** | Basis-point granularity |
| Automatic staged rollouts (auto-advance on health) | **V1** | Needs observability data |
| Release health (OTA funnel + crash-free per release_key) | **MVP funnel / Obs-MVP health** | Core differentiator |
| Crash-aware auto-pause | **Obs-MVP** | Sequential tests + guards |
| Auto-rollback | **V1 (opt-in, capability-gated)** | Only `last-known-good`-capable adapters |
| Smart targeting (per-device rules, segments, geo) | **V1** | Uncached `/check` path |
| CI/CD integrations | **MVP** GitHub Actions (OIDC) → **V1** GitLab, Bitrise, Codemagic, CircleCI | |
| AI release analysis | **Enterprise** | Grounded in telemetry, per-tenant opt-in |
| Self-hosting (Helm, BYO cloud) | **Enterprise** | G5. Needs Valkey (BSD) not Redis 8 (AGPL/SSPL) [V] |
| Enterprise security (SSO/SCIM, audit export, protected channels with approvals, CMEK) | **Enterprise** (protected channels **V1**) | |
| Multi-region distribution / regional cells | **Enterprise** | Residency (EU, IN, US) |
| China / restricted networks, multi-CDN | **Enterprise** | G9 |
| Native Kotlin/Swift code OTA | **Infeasible** (prohibited) | DPLA 3.3.1(B), Play DNA [V] |
| Flutter code push without an engine fork | **Infeasible** (v1). Partnering or a multi-year engine effort | Shorebird model [V] |
| Bypassing store review | **Infeasible** (never) | Product rule |

---

## 22. Observability deliverables (B14)

Each row summarises the decision and links to depth in [03](./03-observability.md).

| B14 deliverable | Summary | Depth |
|---|---|---|
| **Sentry comparison** | Copy the *shape* (edge validator → durable queue → stateless processors → columnar store), not the service count. Server is FSL, so no competing SaaS. SDKs are MIT, so we may study and vendor them with attribution. Sentry's gap: OTA update is a tag, not a release dimension [V] | [§2](./03-observability.md#2-sentry-deep-dive-b14-sentry-comparison) |
| **Competitor matrix** | Sentry, Crashlytics, Datadog, Embrace, BugSnag, PostHog, Luciq, bitdrift, Faro, OTel DIY | [§3](./03-observability.md#3-competitor-matrix-b14), §6.2 here |
| **Framework capability matrix** | Android/iOS/RN/Expo/Flutter/Capacitor/Lynx × crash, symbolication, startup, frames, network, replay, tracing, logs. Lynx has hooks but no vendor SDK | [§5](./03-observability.md#5-framework-capability-matrix-b14) |
| **SDK architecture** | Thin facades over a native core. `ReleaseIdentityProvider` from the OTA engine. Budgets <5 ms init, <5 MB idle | [§6](./03-observability.md#6-sdk-architecture-b11-b14), §16.2 here |
| **Ingestion architecture** | Rust/Go edge (auth, quotas, scrub, sampling, outcomes) → SQS/outbox (MVP) or Kafka/Redpanda (≥100M/month) → processors → symbolication → grouping → ClickHouse/Postgres/S3 | [§7](./03-observability.md#7-ingestion-architecture-b12-b14) |
| **Storage architecture** | ClickHouse (events, spans, logs, sessions, replay index), Postgres (issues, rules, releases), S3 (payloads, replays, debug files), Redis/Valkey (quotas, dedup). OpenSearch not in v1 | [§7.3, §8](./03-observability.md#8-storage-architecture-p) |
| **Tracing** | Hybrid: OTLP/HTTP for spans/logs/metrics (stable [V]). W3C `traceparent` to allow-listed hosts. Backend OTel joins on trace_id. Head sampling with errors always kept | [§4.5, §9](./03-observability.md#9-tracing-b4-p) |
| **Replay** | Screenshot + on-device mask (text, images, inputs, WebViews masked by default), 1 fps, 5 s segments, on-error buffer. Wireframe mode later for regulated tenants. Lynx masking is a spike | [§10](./03-observability.md#10-session-replay-b3-b14) |
| **Grouping strategy** | Fingerprint → rules → in-app symbolicated frames (no line numbers) → type+normalised message. Versioned config, no silent splits, merge/unmerge. "Resolved in OTA update U" | [§12](./03-observability.md#12-grouping-strategy-b1-b14-p) |
| **Release health** | Crash-free sessions/users, adoption (10 % / 6 h per Sentry [V]), ANR/hang rates, reporting-lag window (2 h or 50 % relaunch) | [§13.2](./03-observability.md#132-computation-p) |
| **OTA correlation** | Shared release identity (§9 here). Concurrent control (U vs U₀ on same native build). mSPRT / group-sequential. Guards. Pause at p<0.01, rollback at p<0.001 only if capability + tenant policy allow | [§13](./03-observability.md#13-release-health-and-ota-correlation-b6-b14) |
| **Alerting** | New issue, regression, crash-free drop, ANR spike (0.47 % Play threshold [V]), OTA install failure (>2 %, n≥200), release gate. Dedup → route → escalate. Email/Slack/Teams/Discord/webhook/PagerDuty/Jira/GitHub | [§14](./03-observability.md#14-alerting-b9-p) |
| **Analytics** | Separate consent bucket. Same ClickHouse, separate tables. v1 = events, screens, identify, DAU/WAU/MAU, retention, funnels. Export + PostHog/Segment shim instead of building cohorts/journeys early | [§15](./03-observability.md#15-product-analytics-feedback-ai-b7-b8-b10-p) |
| **Privacy model** | Scrub on device and at the edge. Consent buckets enforced server-side. Regional cells. Deletion API. TTLs. GDPR Arts. 5/17/25/28/32/33/44 [V]. DPDP Rules 2025 (core obligations about mid-May 2027 [A]; compression reports unresolved). Apple privacy manifest, Play Data safety | [§16](./03-observability.md#16-privacy-model-b13-b14) |
| **Cost at telemetry volumes** | S $277 · M $291 · L $1,738 · XL $6,438 (compacted), against Sentry Team $55 / $401 / $3,474 / $29,008 and Datadog $65 / $522 / $4,886 / $45,936 [V list, A arithmetic] | [§17](./03-observability.md#17-cost-at-telemetry-volumes-b14), §20 here |
| **MVP and enterprise roadmap** | Folded into §25 here | [§18](./03-observability.md#18-roadmap-b14) |

---

## 23. Major decisions

| # | Decision | Alternatives | Pros of choice | Cons / risks | Why it wins |
|---|---|---|---|---|---|
| D1 | **Own OTA engine**, Delta as reference only | Fork Delta; build on hot-updater; build on CodePush server | Signing, tenancy, multi-framework, rollback designed in. No license ambiguity | More build effort | Delta's gaps are structural (MD5, IAM admin, no tenants, iOS has no recovery) [V]. hot-updater's server/console carry hosted-attribution terms [V]. CodePush server is archived and Azure-bound [V] |
| D2 | **Expo as a server-side protocol facade** | Custom Expo client SDK; skip Expo | No client to maintain. Works with stock `expo-updates`. Largest demand | Unspecified headers can drift. RSA only. No device anti-rollback | Spec explicitly targets self-hosters [V]. Conformance tests contain the drift risk |
| D3 | **Shared native engine + thin host bindings** for RN, Lynx, Capacitor and native content | Separate SDK per framework; expo-updates in bare RN | One security-critical codebase per OS to audit and fuzz. Release identity before JS. Ed25519 + anti-rollback | Engine must be generic enough for four hosts | Security code is where bugs cost most. Dedup it. Using expo-updates in bare RN stays a fallback if POC 1 fails |
| D4 | **Modular monolith, 3 deployables** | Microservices; serverless (Delta-style) | One transaction boundary for publish → rollout → manifest. Simple ops | Module discipline needed | Small team. Extract ingest first when needed [02 §5.2] |
| D5 | **NestJS on Fastify (TypeScript)** | Plain Fastify; Go/Kotlin | One language with CLI and adapters. Enforced modules. Fastify escape hatch | Framework weight; Express recipes break [V] | DX and team velocity [02 §5.1] |
| D6 | **Postgres (RLS) + ClickHouse from day one** | Postgres only; DynamoDB | Relational control plane. Columnar telemetry without a later migration | Two stores; ClickHouse fixed minimum (~$160/month) | 500M+ events/month don't belong in OLTP [02 §5.3, 03 §7.3] |
| D7 | **Ed25519 + TUF-inspired hierarchy** (RSA only in Expo facade) | Single embedded RSA key (status quo); full TUF client | Rotation without binary. Freeze/rollback detection. Tenant-held keys | SDK verification complexity. Android <33 needs a bundled Ed25519 | Closes G2/G3, which no competitor documents [02 §2.4] |
| D8 | **Pluggable CDN** (CloudFront v1 → Bunny/R2 tier) | Single CDN | Egress 10–20× cheaper at scale without security impact (signed manifests) | Cloudflare large-file terms need written confirmation [V/A] | Egress is 79 % of a 10M full-bundle bill [A] |
| D9 | **Cacheable signed head doc with client-side bucketing** | Uncached per-device decision API; Delta's 7-day cache | Origin load ≈ keys ÷ TTL. Halt propagates in ≤60 s + check interval | Per-device targeting needs an uncached path. Expo facade must stay uncached | Rollout % is not a security boundary [02 §6.5] |
| D10 | **Universal CLI + npm adapter plugins, monorepo** | Per-framework CLIs | One DX. Independent adapter cadence. Third-party adapters | Plugin API versioning | Matches the "one platform" vision (§17.1) |
| D11 | **Hybrid telemetry protocol** (OTLP + purpose-built crash/replay/session endpoints) | Pure OTel; proprietary only | Backend correlation and BYO collector. No block on immature mobile semconv | Two protocol surfaces | Mobile semconv is Development, OTLP is stable [V] |
| D12 | **Build own observability pipeline**, don't fork Sentry | Fork Sentry server; use ≥2-year-old FSL-converted versions | Freedom to sell. OTA-native data model | Large build | FSL forbids competing use [V]. Old versions mean missing security fixes |
| D13 | **Expo first, bare RN in the same MVP** | RN only; Capacitor first (Appflow window) | Fastest path to demand (Expo). Validates universal engine (RN) | Two adapters in MVP | Ranked #1/#2 by feasibility × demand [01 §8]. Capacitor follows in V1 to catch the 2027-12-31 window |

---

## 24. POC roadmap

Rule [P]: **no framework is claimed as supported until its POC passes the lifecycle conformance suite** (check → verify → install → activate → health → rollback, plus tamper, replay and freeze).

| POC | Objective | Prerequisites | Repos to study (reference) | Experiments | Expected output | Success criteria | Limitations | Complexity |
|---|---|---|---|---|---|---|---|---|
| **1. RN OTA (Delta as reference)** | Prove own engine + RN binding on Android and iOS, and measure Hermes base-bytecode patch gains | RN ≥ 0.8x New Arch sample app, Hermes, devices (incl. Android <33, iOS 15+) | zepto-labs/react-native-delta, delta-cli (ideas only); expo-updates bare integration | (a) bsdiff with vs without `-base-bytecode` over 10 real release pairs; (b) patch from embedded baseline; (c) crash-before-content and JS-error-at-launch rollback on both OSes; (d) kill-during-download resume; (e) Ed25519 verify on Android 10/12 (bundled impl) vs P-256 native; (f) TurboModule vs Nitro facade | Patch-size distribution, engine prototype, rollback matrix | Patch ≤ 35 % of full median [A target]; zero bricks in 500 fault-injection runs; verification adds < 50 ms per launch | Single sample app; RN upgrade path not covered | **High** |
| **2. Expo facade** | Serve stock `expo-updates` from universal release rows | Expo SDK (latest 2–3 versions), dev + release builds | expo/custom-expo-updates-server, expo-updates source, protocol spec | Manifest + multipart + RSA signing; `A-IM: bsdiff`/226; `rollBackToEmbedded`; channel header override; `Expo-Recent-Failed-Update-IDs` ingestion; fingerprint policy incl. Nitro module | Facade prototype + CI conformance tests pinned to expo-updates versions | Stock client updates, patches, rolls back across 3 SDK versions; no client fork | Unspecified headers may change | **Medium** |
| **3. Native Kotlin content/config** | Content/config/SDUI updates via shared engine | Android sample app (Compose) | Play policy docs, Feature Delivery docs | Signed content set (JSON, images, fonts, SDUI schema); read-only files (Android 14 DCL rule); schema-version compat; rejection of DEX/.so in payload | `ota-content` binding prototype | Atomic swap, rollback to last-known-good, payload validator rejects native code | Not logic OTA by design | **Low–Medium** |
| **4. Native Swift content/config** | Same on iOS | iOS sample (SwiftUI) | DPLA 3.3.1(B), Guideline 2.5.2/2.5.19/4.2.3 | Same as POC 3; CryptoKit Ed25519; privacy manifest; reviewer-notes template | `OTAContent` prototype + review notes draft | As POC 3; no required-reason API gaps flagged by Xcode | Review outcome not testable in a POC | **Low–Medium** |
| **5. Lynx** | Determine Lynx compatibility key and prove template OTA | Lynx host apps on iOS/Android, Rspeedy build | lynx-family/lynx (`LynxTemplateProvider`, `TemplateBundle`, `LynxViewClient`) | Load verified bundle via provider; swap across Lynx SDK minor versions to find what invalidates a bundle; health signal via `onFirstScreen`; error hooks; source-map format | Compatibility rules doc + binding prototype | Deterministic runtime-ID rule; rollback on load error; no crash on incompatible bundle | Format undocumented, may change | **Medium–High** |
| **6. Common backend compatibility API** | Validate universal model serves all adapters | POCs 1–3 in flight | — | Release/artifact/runtime model, head doc + manifest signing, deployment seq, rollout bucketing, Expo facade on same rows, RLS cross-tenant tests, patch worker sandbox | Backend skeleton + OpenAPI | Same release data serves native-v1 and Expo facade; RLS tests pass; publish → device ≤ 60 s after purge | Single region | **Medium** |
| **7. Universal CLI with adapters** | Prove plugin contract and DX | POCs 1, 2, 6 | hot-updater adapter contract (study) | `ota init` detection + native config *plan*; build/upload/sign via Expo and RN adapters; `--sign-cmd` with KMS and local HSM; GitHub OIDC flow | CLI prototype + adapter-api v0 | Expo and RN adapters work through same commands; third adapter (content) added without touching CLI core | Lynx/Capacitor adapters later | **Medium** |

Observability spikes, run alongside [P] ([03 §19](./03-observability.md#19-unresolved-questions)): OTel-Android size/startup cost, ClickHouse load test for release-health queries, Lynx replay masking.

---

## 25. MVP scope, V1 roadmap, enterprise roadmap

### 25.1 OTA MVP [P]

| In | Out |
|---|---|
| Adapters: **Expo facade**, **bare RN** (own engine) | Capacitor, Lynx, native content (V1) |
| Control plane: orgs, projects, apps, platforms, environments, channels, RBAC (owner/admin/developer/viewer), PATs, CI OIDC (GitHub), audit log | SSO/SCIM, custom roles |
| Builds/runtimes, embedded baseline upload, releases, bsdiff patches (top-N bases + on-demand), full fallback | Asset-level diffing beyond launch bundle [A: evaluate] |
| Signing: Ed25519 (native-v1), RSA (Expo), Mode A `--sign-cmd` + Mode B KMS, seq + expiry, offline root ceremony | Key rotation UX (V1) |
| Deployments, manual staged rollout (bp), pause/resume, rollback (previous / embedded) | Auto-advance, per-device targeting |
| OTA funnel + version distribution (ClickHouse) | Release health statistics (Obs-MVP) |
| CLI (`init, builds, release, deploy, rollout, rollback, keys, devices, doctor, ci setup github`) | Other CI templates |
| Dashboard: overview, apps, releases (release view without health panel), deployments, channels, devices, keys, team, audit, billing (Stripe [A]) | Observability screens |
| Single region, Multi-AZ, CloudFront, S3 replica | Bunny tier, multi-region |

### 25.2 Observability MVP [P] ([03 §18](./03-observability.md#mvp--46-months-after-the-ota-mvp-observability-for-rnexpo--native-hosts-p))

Android/iOS/RN-Expo SDKs (crashes, JS errors, ANR/hangs, breadcrumbs, sessions, offline queue) · shared release identity · symbolication (source maps with Debug IDs, R8, dSYM) via `ota release` · ingest edge → SQS/outbox → ClickHouse · issues with grouping v1 and "resolved in OTA" · release health per `release_key` · **auto-pause** with guards (rollback manual) · alerts (new issue, regression, crash-free drop, OTA install failure; email, Slack, webhook) · scrubbing, consent, deletion, retention, privacy manifest.

### 25.3 V1 [P] (≈ 6–9 months after MVP)

- **Adapters:** Capacitor (prioritised for the Appflow window, which ends 2027-12-31), Lynx (if POC 5 passes), native Kotlin/Swift content/config/SDUI.
- **OTA:** key rotation without a binary, protected channels with approvals, auto-advance rollouts, opt-in capability-gated auto-rollback, per-device targeting and segments, GitLab/Bitrise/Codemagic/CircleCI templates, a Bunny/R2 egress tier, asset diffing.
- **Observability:** performance (app start, TTID/TTFD, frames, HTTP), OTLP ingest + W3C propagation, session replay, logs, Flutter and Capacitor SDKs, Teams/Discord/PagerDuty/Jira/GitHub, a second region, Kafka at the L tier.
- **Flutter (addendum §30):** Tier 0 observability SDK; Tier 1 adapter for signed content, config and rfw SDUI; Tier 2a "bring your own Shorebird" (wrap its CLI, tag telemetry with the patch number, per-patch release health) in V1+.
- **AI (addendum §31):** R2 MCP tools behind ChangeRequest + dashboard WebAuthn approval; RAG (pgvector hybrid) for issue summaries, similar issues and release-regression analysis; in-dashboard AI with citations; typed metric query language over ClickHouse.

**Observability MVP addition (addendum §31):** read-only remote MCP server (R0 tools) plus R1 tools (pause rollout, issue triage), OAuth 2.1, audit log, and local `ota mcp` over stdio (read-only by default).

### 25.4 Enterprise [P] (from ≈ month 18)

- **Identity and compliance:** SSO/SAML + SCIM, SIEM audit export, CMEK, custom retention, SOC 2 [A].
- **Residency and delivery:** regional cells (EU, IN, US), China/restricted-network delivery and multi-CDN.
- **Deployment options:** self-hosted Helm distribution (Valkey, MinIO, ClickHouse) and BYOC.
- **Integrity:** App Attest / Play Integrity against telemetry poisoning.
- **Analytics and AI:** regional or BYO-model AI (Bedrock regions for EU/IN, self-hosted embeddings), opt-in source-code corpus, Qdrant/BYOC vector store, product analytics module, user feedback, wireframe replay. (Core AI moved to the Obs-MVP and V1 per §31.)
- **Further frameworks:** Lynx replay masking, Expo Exact adapter (at its 1.0), Flutter Tier 2b Shorebird partnership/reseller (needs a direct conversation; no public partner programme), Flutter `flutter_eval` Labs if its POC passes.
- **Privacy:** DPDP Consent Manager integration.

---

## 26. Timeline

**Team assumptions** [A]:

| Team | Composition | Notes |
|---|---|---|
| **Core (baseline)** | 6 engineers: 2 backend (TS), 1 Android/Kotlin, 1 iOS/Swift, 1 CLI/RN/TS, 1 frontend (dashboard). Plus part-time security engineer (0.3 FTE) and product/eng manager | Assumes senior engineers with mobile-infra experience |
| **Observability add-on** | +3 engineers: 1 data/ClickHouse, 1 native SDK, 1 backend/ingest | Without it, observability runs sequentially after the OTA MVP |
| **Lean alternative** | 3 engineers | Multiply durations by ≈ 1.6–2× and drop parallel tracks |

**Schedule** (ranges from a start in January 2027) [A/P]:

| Phase | Duration | Calendar (if started Jan 2027) | Exit criteria |
|---|---|---|---|
| Phase 0: POCs 1–7 (parallel), security design review, offline root ceremony dry-run | **2–3 months** | Jan → Mar 2027 | All MVP POCs pass conformance; go/no-go on Lynx and Ed25519-on-Android approach |
| Phase 1: **OTA MVP** (Expo + bare RN), private beta | **+4–6 months** (6–9 months total) | Jun → Sep 2027 | 5–10 design-partner apps in production; zero bricking incidents; publish→device ≤ 60 s |
| Phase 2a: **Observability MVP** with auto-pause | **+4–6 months after OTA MVP** (or overlapping Phase 1 with +3 engineers, landing at months 9–12) | Oct 2027 → Mar 2028 (sequential) / Sep → Dec 2027 (parallel) | Auto-pause validated on partner traffic; false-pause rate measured |
| Phase 2b: **V1** (Capacitor, Lynx, native content, auto-rollout, replay, perf) | **+6–9 months after MVP** | Dec 2027 → Jun 2028 | Capacitor GA before or soon after the Appflow end-of-life (2027-12-31). Note the risk: a sequential schedule misses the window |
| Phase 3: **Enterprise** | from **month 18–30** | mid-2028 → 2029 | First enterprise contract on SSO/residency/self-host |

Capacitor timing [P]: catching Appflow migrations requires a Capacitor beta in Q4 2027. That means either the observability add-on team, or pulling Capacitor ahead of Lynx inside V1.

---

## 27. Tech stack

| Layer | Choice [P] | Basis |
|---|---|---|
| Backend language/framework | TypeScript, NestJS on FastifyAdapter; plain Fastify routes for hot paths | [02 §5.1](./02-competitors-security-cost.md#51-backend-language-and-framework) |
| Ingest edge (observability) | Rust or Go stateless service | [03 §7.2](./03-observability.md#72-proposed-pipeline-p) |
| System of record | PostgreSQL (RDS Multi-AZ) with RLS (`FORCE`, non-owner role) | [V] RLS doc |
| Telemetry store | ClickHouse Cloud (Basic → Scale) | [V] pricing |
| Cache / queue | Valkey (ElastiCache) + BullMQ (`noeviction`, AOF) | [V] BullMQ prod guide |
| Stream (later) | SQS or PG outbox in MVP → Kafka (MSK) / Redpanda at ≈100M events/month | [03 §7.3] |
| Object storage | S3 behind `BlobStore` port (R2/MinIO/GCS compatible) | [02 §5.5] |
| CDN | CloudFront (OAC, signed URLs) behind `DeliveryProvider`; Bunny Volume / Cloudflare R2 tier later | [02 §5.6] |
| Compute | ECS Fargate ARM + ALB; EKS only for self-hosted Helm / large multi-region | [02 §5.7] |
| Keys | AWS KMS (Ed25519 / P-256 / RSA), offline YubiHSM-class tokens for root [A] | [V] KMS key specs |
| Signing algorithms | Ed25519 default, ECDSA P-256 alternative, RSA-PKCS1v1.5-SHA256 for Expo; `alg`/`keyid` agility toward ML-DSA | [02 §3.3] |
| Device engine | Kotlin (coroutines, OkHttp) / Swift (async/await, URLSession, CryptoKit); bspatch C core, fuzzed | [P] |
| RN facade | TurboModule or Nitro (POC 1 decides) | [P] |
| CLI | Node ≥ 20 [A], oclif-style command framework [A], pnpm + changesets monorepo, npm provenance | [P] |
| Dashboard | Next.js/React + TypeScript, OpenAPI-generated client | [P] |
| Auth | OIDC (dashboard), PATs, CI OIDC federation, WebAuthn MFA; SAML/SCIM enterprise | [02 T1–T2] |
| Telemetry protocols | OTLP/HTTP + custom crash/replay/session endpoints; W3C trace context | [03 §4.5] |
| Supply chain | SLSA L3 provenance, Sigstore for our artifacts, Rekor entries for publish attestations | [02 §3.2] |
| Billing | Stripe [A] metered usage (MAU, GB, events) | [A] |

---

## 28. Risk register

L = likelihood, I = impact (H/M/L). All mitigations are [P].

| ID | Category | Risk | L | I | Mitigation |
|---|---|---|---|---|---|
| R1 | Technical | Expo client's unspecified headers or bsdiff behaviour change between SDKs, breaking the facade | M | H | Pinned CI conformance across 3 SDK versions; full-bundle fallback; ask Expo to spec the extension |
| R2 | Technical | Device-engine bug bricks apps (boot loop, bad rollback) | M | **H** | Boot-loop counter → embedded; fault-injection suite; staged rollouts by default; never delete embedded |
| R3 | Technical | Ed25519 on Android <33 needs a bundled implementation (size, audit) | M | M | POC 1 picks an audited library or defaults to P-256 natively |
| R4 | Technical | Lynx bundle compatibility undocumented / format changes | H | M | POC 5 gate; conservative runtime ID (exact engine version); defer if unstable |
| R5 | Technical | Hermes base-bytecode gains small or break across Hermes upgrades | M | L | Measure in POC 1; generic bsdiff still works; runtime ID includes Hermes version |
| R6 | Technical | Telemetry poisoning triggers false auto-pauses or hides crashes | M | M | Guards, per-device caps, rate limits; pause-only automation by default; attestation for enterprise |
| R7 | Technical | ClickHouse sizing / cost at L–XL off by 2× | M | M | Load test before Obs-MVP; compacted S3; retention tiers |
| R8 | Technical | Small apps never reach statistical thresholds | H | L | Human gates and simple threshold alerts for low traffic; transparent "insufficient data" state |
| R9 | Policy | Apple applies 2.5.2 strictly to an OTA-using app | L–M | H | Interpreted-only engine; reviewer-notes template (2.3.1); no dormant features (2.5.19); legal review |
| R10 | Policy | Play flags interpreted payloads as policy violations | L | H | Content and interpreted only, no DEX/.so; customer guidance on Play content policies |
| R11 | Policy | Privacy-label / Data safety misdeclaration by customers using our SDK | M | M | Ship privacy manifest + Data safety mapping per enabled feature |
| R12 | Business | Price compression ($0.0005–0.002/MAU; Bitrise free to 100K) | **H** | H | Compete on universality + release health + security; generous free tier on shared infra; bundle OTA + observability |
| R13 | Business | Expo strengthens EAS (signing included, health features), shrinking Expo demand | M | H | Multi-framework value; self-host/enterprise; RN bare + Capacitor + Lynx breadth |
| R14 | Business | Missing the Capacitor migration window (Appflow ends 2027-12-31) | M | M | Add-on team or Capacitor-first inside V1 |
| R15 | Business | Long enterprise sales cycles vs runway | M | H | Design partners early; self-serve tiers; SOC 2 readiness planned |
| R16 | Legal | Accidental use of FSL code (Sentry server/Relay/Symbolicator) in our SaaS | L | H | Clean-room policy; dependency license scanning; counsel review for any ≥2-year-old converted versions |
| R17 | Legal | hot-updater server/console attribution and trademark terms; AGPL Capgo backend | L | M | Study only; no embedding [02 §2.3] |
| R18 | Legal | Delta license ambiguity ("MIT" headed "All rights reserved") | L | L | No code reuse; ideas reimplemented independently |
| R19 | Legal | DPDP commencement dates and cross-border rules change; GDPR transfer issues | M | M | Regional cells; consent buckets; track egazette; DPA + sub-processor list |
| R20 | Legal | Redis 8 licensing in a self-hosted distribution | L | M | Valkey (BSD) |
| R21 | Security | Platform insider / control-plane compromise signs malicious releases | L | **H** | Tenant-held keys; KMS policies + 2-person approval; offline threshold root; audit chain |
| R22 | Operational | Cloudflare CDN terms limit large-file delivery | M | M | Use R2 (Developer Platform) path; written confirmation before relying on it; keep CloudFront |
| R23 | Business | Flutter code push depends on Shorebird (hosted-only, ToS bans derivative works and self-hosting) | H | M | Position Flutter as content/rfw + observability; BYO-Shorebird integration; pursue partnership; never fork the engine |
| R24 | Policy | Shorebird Android patches replace `libapp.so` (native code) | M | M | Do not distribute patches ourselves; customer's own Shorebird account and legal reading; document it clearly |
| R25 | Technical | `flutter_eval` immaturity (single maintainer, partial Flutter coverage, ~Python speed) | H | L | Labs only, opt-in, after POC |
| R26 | Security | Prompt injection via attacker-controlled telemetry reaching MCP/AI | H | H | Humans approve R2 outside the model; tagged/sanitised telemetry envelopes; screening; red-team CI suite ([05](./05-mcp-rag-ai.md)) |
| R27 | Technical | MCP spec churn (2026-07-28 was breaking) and uneven client support for URL-mode elicitation | M | M | Official SDK v2 with back-compat; dashboard approval doesn't depend on client features |
| R28 | Legal | Erasure must reach embeddings and LLM-provider copies | M | M | Chunk→source lineage with cascade delete; ZDR where eligible; counsel review of provider retention |
| R29–R34 | Various | Further AI risks: cost blow-up, hallucinated numbers, residency, ZDR gaps | — | — | See [05-mcp-rag-ai.md](./05-mcp-rag-ai.md) risk table (its R23–R34 numbering is local to that note) |

---

## 29. Unresolved questions

Consolidated from [01 §10](./01-frameworks-delta-policy.md#10-unresolved-questions), [02 §7](./02-competitors-security-cost.md#7-unresolved-questions) and [03 §19](./03-observability.md#19-unresolved-questions), plus new items from this synthesis.

**Policy and legal**
1. Has Apple published anything in 2026 that reconciles Guideline 2.5.2 with DPLA 3.3.1(B) for RN-style OTA? Legal review needed.
2. Can a Play Feature Delivery on-demand module be added or updated without a new versionCode? Current reading is no [A].
3. Which privacy-manifest reason codes does our SDK need (UserDefaults CA92.1, file timestamps)?
4. Is "App interactions" alone enough for replay screenshots under Play Data safety, or is "Photos and videos" also needed?
5. What are the definitive DPDP Rules commencement dates? Was the 18-month window compressed (Jan 2026 proposals; "13 Mar 2027" for Ss. 9–10 per secondary sources)?
6. Will counsel approve using ≥2-year-old Relay or Symbolicator versions under their future licenses? Is the security-patch gap acceptable?
7. Will Cloudflare confirm in writing that serving OTA bundles from R2 on a custom domain is compliant at scale?

**Frameworks**
8. Does Delta's iOS `URL(string:)` bundle path actually load on device? This is a reference-only question that tells us about production behaviour.
9. What are the real Hermes `-base-bytecode` patch gains, and how does it behave across Hermes/RN upgrades?
10. Will Expo spec the bsdiff/`A-IM` and `Expo-*` headers, and how stable are they across SDKs?
11. **(New)** Does the stock `expo-updates` client enforce any form of anti-rollback when a server returns an older update ID, and how does it order updates (`createdAt` vs server order)? This determines how our Expo rollback (roll-forward-to-old-bits) and freshness guarantees behave.
12. What invalidates a Lynx template bundle (engine version, PrimJS bytecode version, native modules)? Can Lynx elements be mapped to native views for replay masking? What is the source-map format?
13. Does Expo's `fingerprint` policy fully cover Nitrogen-generated code?
14. Will Expo Exact's OTA protocol be hostable by third parties? Revisit at 1.0.
15. What is NativeScript AppSync's maintenance status? And Capacitor's official live-update guidance (the docs page 404s)?

**Security and infrastructure**
16. Android below API 33: which audited Ed25519 implementation, and what binary-size cost? Or default to P-256?
17. Should the manifest be wire-compatible with TUF metadata, or stay a compact custom format?
18. Is CloudFront flat-rate suitable for multi-tenant traffic on one distribution, and what does "traffic delivery might be adjusted" mean in practice?
19. Should free tiers be Mode A (tenant-held keys) only, to avoid $1/key/month KMS cost on the long tail?
20. Which telemetry-attestation options (App Attest, Play Integrity) are viable per platform and policy?
21. **(New)** What is the right head-doc TTL versus check cadence trade-off, given the rollback latency target (proposed ≤60 s + next check)?

**Observability and statistics**
22. What are the APK size and startup overhead of the OTel Android SDK? Does our core embed OTel or only speak OTLP?
23. Validate ClickHouse compute sizing at L/XL with a load test.
24. What are realistic per-tenant baseline crash rates, and the time-to-decision for small apps?
25. **(New)** Validate the device-to-telemetry mapping (100 events/device/month, 10 % replay sampling) with design-partner data. The combined cost table in §20 depends on it.
26. How much OTLP does Sentry accept today? Can hang/launch metrics be pulled from Xcode Organizer via App Store Connect? How does Crashlytics detect Android ANRs?
27. Is replay unsupported in Expo Go and dev clients?

**Competitors and pricing**
28. Unverified competitor details: Revopush diff/signing, Stallion signing algorithm, Capawesome rollout controls, Codemagic Patch internals, Pushy, Embrace pricing ($80/100K sessions is a search snippet).
29. What is the real-world patch-size distribution for RN/Hermes, Capacitor and Flutter? The 25 % figure relies on vendor claims.

**Addendum questions (detail in 04/05):**
30. Does Shorebird expose a public HTTP API for listing and rolling back patches (needed for BYO-Shorebird auto-pause)? Is Shorebird open to a partnership/reseller deal?
31. Would Play accept Shorebird-style `libapp.so` patches under the Device and Network Abuse policy? This is a legal question, not settled.
32. Is a BM25 extension (`pg_textsearch` or similar) available on RDS? RDS pgvector is at 0.8.6.
33. How many MCP clients support URL-mode elicitation today?
34. What is the legal position on LLM-provider-held copies after a GDPR/DPDP erasure request?
35. Which Claude model IDs and prices are current? The 05 note cites `claude-opus-5-6` / `claude-sonnet-5-6` / `claude-haiku-5-5` from official docs; re-verify at implementation time.

---

## 30. Addendum A: Flutter support (tiered)

Full detail, citations and POC plan: [04-flutter.md](./04-flutter.md). All tiers are [P]; the facts behind them are [V] in 04.

**Why we don't build Flutter code push ourselves** [V]:
- Shorebird's CLI, Rust updater and patch tool are open (MIT/Apache-2.0) and its engine fork is BSD-3. But the fork depends on a **private Dart SDK**, and the iOS linker ships as a binary with no public source. The founder confirmed the interpreter and server are closed (issue #485). Nobody can rebuild iOS code push from the public repos.
- Self-hosting is refused in writing ("No, on any plan, Enterprise included"), a community self-hosting PR (#3469) was declined, and the ToS bans derivative works and sub-licensing.
- On Android, a Shorebird patch replaces `libapp.so` (native code). That conflicts with this report's no-native-OTA rule (§5).
- An engine fork of our own would track a fast Flutter release cadence (4 minor + 36 hotfix stable releases in 2026). Estimated cost: 2–3 engineers ongoing for Android alone, plus a multi-year VM effort for iOS [A]. Rejected.

| Tier | What | Where in roadmap | Mechanism |
|---|---|---|---|
| 0 | Flutter observability SDK | V1 | `FlutterError.onError` + `PlatformDispatcher.instance.onError`; `--split-debug-info` symbol upload keyed by `build_id`; `FrameTiming` frame metrics |
| 1 | Flutter content adapter | V1 | Signed content/config/assets plus **Remote Flutter Widgets (`rfw` 2.0.0, Flutter team)** SDUI over our shared device engine. Runtime ID = hash(Flutter framework + engine + Dart + native build + plugin set + rfw widget catalogue). rfw can't add new widgets |
| 1.5 | `flutter_eval` Labs | Enterprise/Labs, POC-gated | Dart interpreted at pre-declared points. Policy position similar to RN bundles; immature (single maintainer, about Python speed) |
| 2a | "Bring your own Shorebird" | V1+ | Wrap the Shorebird CLI; tag telemetry with the Shorebird patch number; per-patch crash-free rate and alerts; symbol upload per patch (Shorebird #3500) |
| 2b | Shorebird partnership / resale | Enterprise | Needs a direct conversation; there is no public partner programme |

Not OTA: **deferred components** are Android-only, delivered through Play, and need a new AAB for every change [V].

Adapter contract impact: the Flutter adapter is a normal build-side plugin + `HostBinding` over the shared engine (§10), with `capabilities = { logicOta: false, contentOta: true, sdui: "rfw", rollback: true }`. BYO-Shorebird is an **integration**, not an adapter: it delivers nothing itself and only correlates releases with telemetry.

## 31. Addendum B: MCP server and RAG / AI layer

Full detail, tool catalogue, diagrams and decision tables: [05-mcp-rag-ai.md](./05-mcp-rag-ai.md).

**Verified context** [V]:
- The current MCP spec revision is **2026-07-28**, and it is breaking: no sessions or `initialize`; multi-round-trip input requests replace server-initiated elicitation; Client ID Metadata Documents replace dynamic client registration.
- The official TypeScript SDK v2 (Apache-2.0) implements it, has a Fastify adapter, and falls back for older clients.
- Sentry, Expo, Datadog, GitHub, Cloudflare and Linear all ship remote MCP servers over Streamable HTTP with OAuth. None of them enforces human approval on the server for destructive actions.

**MCP design** [P]:

| Aspect | Design |
|---|---|
| Deployable | Stateless `mcp-edge` built from the monolith repo, on Fargate, with **no KMS/signing permissions** |
| Auth | Our identity module acts as the OAuth 2.1 authorization server; tokens are audience-bound to MCP and org-bound. Effective permission = OAuth scope ∩ RBAC role ∩ grant constraints ∩ org policy |
| Tool tiers | **R0** read (apps, releases, release health, issues with symbolicated stacks, release comparison, crash-free rate, replay summary) · **R1** reversible (pause rollout, triage issue) · **R2** destructive (deploy, rollout %, resume, rollback) |
| R2 safety | R2 tools only create a pending **ChangeRequest**. Production and protected channels need approval in our dashboard with WebAuthn (reached through URL-mode elicitation). MCP can only point channels at releases CI already signed |
| Local | `ota mcp` over stdio from the CLI, read-only by default |
| Ops | Every call audit-logged; per-token and per-org rate limits |
| Injection defence | Telemetry is attacker-writable (public DSN), so it's returned in tagged, JSON-encoded, sanitised envelopes; optional Haiku screening; red-team suite in CI; mapped to the OWASP LLM Top 10 and Agentic Top 10 |

**RAG design** [P]:
- **Corpora:** issues and symbolicated stacks, breadcrumbs/logs, release diffs and changelogs, runbooks, our docs, resolved issues. Source code is an enterprise opt-in.
- **Granularity:** one document per **issue**, not per event. Per-event embedding would cost about $8K/month in embeddings alone at the XL tier [A].
- **Store:** pgvector in a dedicated Postgres `ai` database with forced RLS; hybrid BM25 + vector search fused by RRF. Qdrant is the scale-out and BYOC path; ClickHouse vector search is deferred.
- **Privacy:** PII scrubbed before embedding. Chunk→source lineage means a GDPR/DPDP erasure cascades to embeddings.
- **Grounding:** answers cite sources (Anthropic `search_result` blocks). **Every number comes from a typed metric query language compiled to ClickHouse**, never from free-form SQL or the model.
- **Cost** [A]: about $0.00015 per new issue indexed, about $0.03 per Sonnet answer, about $0.32 per Opus investigation.
- **Providers:** Anthropic API by default, Bedrock regions for EU/IN residency, ZDR where eligible (Batch, the MCP connector and the Files API are not ZDR-eligible per 05), and BYO-key/model plus self-hosted embeddings for enterprise.

**Roadmap placement:**

| Phase | AI features |
|---|---|
| Obs-MVP | Read-only MCP (R0) + R1 tools, OAuth, audit, local stdio |
| V1 | R2 tools with approvals, RAG, dashboard AI with citations, issue summaries, similar issues, release-regression analysis |
| Enterprise | Regional/BYO model, self-hosted embeddings, source-code corpus, Qdrant/BYOC |
