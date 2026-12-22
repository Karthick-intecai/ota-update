# Research Brief — Universal Mobile OTA + Observability SaaS

Brief received 2026-12-22. Two parts: (A) the OTA platform, (B) mobile observability. This is a **research phase only**: no application code, no implementation.

## Global quality rules (mandatory)

- Read the actual GitHub source code, not just READMEs. Inspect SDKs, CLIs, backend APIs, build scripts, licenses, issues, PRs, discussions.
- Prefer primary sources (official docs, source, specs, official policy pages, official pricing pages) over blogs. Cite a URL for every claim.
- Record the research date. Clearly separate **Verified fact** / **Assumption** / **Proposed design**.
- Never invent framework capabilities. Never assume every framework supports the same OTA mechanism.
- Never recommend arbitrary native executable-code replacement or ways to bypass App Store / Play review.
- Don't fabricate cloud pricing: use official published pricing and state the assumptions.
- List unresolved questions rather than hiding uncertainty.
- For each major architecture decision, give the alternatives, pros, cons, risks, and why the recommended option wins.
- Use Mermaid diagrams, tables, sequence diagrams, and TypeScript/native interface sketches where useful.

---

## PART A — Universal OTA platform

**Vision:** "One OTA platform. Every mobile framework. One unified developer experience." Developers register apps, integrate an SDK/adapter, build and publish updates, manage dev/staging/prod environments, run staged rollouts, monitor adoption, roll back, track native/runtime versions, and plug into CI/CD. Target users range from individual developers to enterprises.

**Zepto Delta is a RESEARCH REFERENCE ONLY.** We won't fork it, build on it, or reuse its backend. Study it to understand existing approaches.
- https://github.com/zepto-labs/react-native-delta
- https://github.com/zepto-labs/delta-cli
- https://github.com/zepto-labs/delta-server

### A1. Frameworks to research (each one separately)
- **React Native** (via Delta source): how the SDK works, patch generation, binary patch application, Android and iOS native integration, bundle manifest, native runtime compatibility, download/install lifecycle, background checks, integrity verification, rollback, CLI architecture, backend API, CDN/storage, limitations and production issues. Which ideas can be reused, extended, reimplemented independently, or replaced.
- **Expo**: expo-updates architecture, EAS Update, runtime versions and policies, channels and branches, manifests, asset delivery, code signing, embedded fallback bundle, update selection, rollback/recovery, managed vs prebuild/bare, dev builds, SDK compatibility. **Key question:** can we run a third-party server that speaks the Expo Updates protocol, or do we need our own integration? https://docs.expo.dev/eas-update/introduction/
- **Native Android (Kotlin/Java)**: App Bundles, Play Feature Delivery, dynamic features, in-app updates, downloadable resources/config, WebView content, runtime code loading restrictions, security restrictions. **Key question:** can Kotlin functionality be updated without a new APK/AAB? What's possible, what needs Play infrastructure, and what's prohibited or unsafe? Don't assume DEX/bytecode OTA is allowed.
- **Native iOS (Swift/ObjC)**: bundle architecture, downloadable resources, remote config, server-driven UI, WebView, JavaScript runtimes, App Store Review Guidelines, code signing. **Key question:** can Swift functionality change without a new app version? Don't design anything that bypasses Apple's executable-code restrictions.
- **Lynx** (https://github.com/bytedance/lynx): architecture, JS runtime, rendering engine, native integration, bundle generation, resource delivery, compatibility, Android/iOS integration. Can an independent Lynx OTA adapter be built?
- **Nitro Modules** (https://github.com/mrousavy/nitro): architecture, C++/Swift/Kotlin bindings, RN compatibility, native binary dependencies. Does it need its own OTA adapter, or does the RN one cover it?
- **"Expo Exact"**: work out what this refers to (a real product or a likely misnomer) and whether it needs separate support.
- **Capacitor, Ionic, NativeScript, Flutter**, and other emerging runtimes. Rank them by feasibility, demand, integration complexity, and business value.

### A2. Competitors
Microsoft CodePush and its forks/ecosystem (App Center retirement, community servers), Expo EAS Update, Shorebird, Ionic Appflow, other RN OTA alternatives, self-hosted solutions, Zepto Delta, and emerging platforms. For each: supported frameworks, update mechanism, SDK, CLI, backend, storage/CDN, release management, rollback, staged rollout, security, **pricing**, DX, open-source status/license, limitations. Build a comparison matrix and identify the gaps a universal multi-framework platform could fill.

### A3. Universal architecture
- **Control plane:** orgs, teams, projects, app registry, platforms, environments, API keys, RBAC, billing, audit logs.
- **Update management:** build registration, native version tracking, runtime compatibility, releases, metadata, channels, manifests, artifacts, delta patches, full-bundle fallback, targeting, rollback.
- **Distribution:** object storage, CDN, signed URLs, cache invalidation, geo distribution, resumable downloads, retries, integrity.
- **Device engine:** check, compatibility, download, verify, install, activate, health check, recovery, rollback, lifecycle events.
- **Analytics:** active installs, availability, download/install success and failure, adoption, version distribution, post-update crash rate, rollback frequency.
- Which parts are universal and which are framework-specific.

### A4. Framework adapter architecture (critical)
An adapter registry under the control plane: RN, Expo, Android native, iOS native, Lynx, Capacitor, Flutter (future), each with its own SDK, CLI plugin, and build integration. A common contract covering build ID, runtime ID, artifact generation/upload, manifest generation, compatibility, check, download, install, activate, rollback, and telemetry. Provide TypeScript and native interface examples. Explain how to keep framework-specific details out of the universal backend.

### A5. SDK and CLI developer experience
Workflow: install CLI → login → init → choose framework → register app → install SDK → native config → build → upload baseline → publish → monitor. Evaluate commands like `ota login|init|apps create|build|release|deploy|rollout|rollback|releases list|devices list`. One universal CLI or framework plugins? Monorepo or independent packages? Give realistic workflows for RN, Expo, Kotlin, Swift, and Lynx.

### A6. Security
Artifact signing, signature verification, SHA-256+, TLS, API auth, app credentials, device auth, replay protection, downgrade protection, artifact access control, signed manifests, key rotation, secrets, tenant isolation, secure rollback, audit logs, supply chain, CI credential protection. Build a threat model: how could an attacker push a malicious update, and how do we stop it? Explain why MD5 alone isn't enough.

### A7. Platform policy and compliance (official sources required)
Apple App Store Review Guidelines, Google Play Developer Program Policies, Android runtime code loading, iOS executable-code rules, privacy, consent, enterprise distribution, SDK requirements. Separate (1) OTA JS/interpreted updates, (2) server-driven UI, (3) remote config, (4) downloadable content, and (5) native binary updates, and mark each permitted, restricted, or prohibited per platform.

### A8. Backend and infrastructure
Evaluate Node/TS, NestJS vs Fastify, PostgreSQL, Redis, BullMQ, S3-compatible storage, CloudFront or alternatives, Docker, Kubernetes (when justified), API gateway, workers, webhooks, event-driven design. Modular monolith vs microservices for v1. Data model covering users, orgs, projects, apps, platforms, native builds, runtime versions, devices, environments, channels, releases, deployments, artifacts, patches, rollouts, rollbacks, analytics events, API keys, subscriptions, with an ER diagram and an infrastructure diagram.

### A9. Dashboard
Overview, orgs, projects, apps, platforms, environments, releases, deployments, channels, devices, analytics, rollbacks, API keys, team, billing, settings. The publish/release view shows status, compatible native versions, targeting, rollout %, download size, patch size, active devices, install success rate, failures, and rollback actions. Provide an information architecture.

### A10. Reliability and scale
1K / 10K / 100K / 1M / 10M devices: API volume, CDN bandwidth, storage, concurrent downloads, DB load, queue throughput, telemetry ingestion, cost optimization, rate limiting, regions, DR. Cost estimates must come from official published pricing, with assumptions stated.

### A11. Differentiation
Universal framework support, delta patching, automatic full-bundle fallback, smart targeting, crash-aware rollbacks, automatic staged rollouts, release health, AI release analysis, CI/CD integrations, self-hosting, enterprise security, multi-region distribution. Classify each as Essential MVP / Important V1 / Future enterprise / Infeasible.

### A12. Proof-of-concept plan
POCs: (1) RN OTA using Delta as a reference, (2) Expo, (3) native Kotlin resource/content updates, (4) native Swift resource/content updates, (5) Lynx, (6) common backend compatibility API, (7) universal CLI with adapters. Each POC lists objective, prerequisites, repos, experiments, expected output, success criteria, limitations, and complexity. Don't claim support for any framework until a POC validates its lifecycle.

---

## PART B — Mobile observability (Sentry-class)

Research Sentry's real features, SDKs, architecture, ingestion, processing, issue management, and dashboard (https://sentry.io/, https://docs.sentry.io/), plus Firebase Crashlytics, Datadog, Embrace, Bugsnag, and others. The goal goes beyond crash reporting to stability, performance, UX, and behavior in one dashboard.

- **B1. Errors/crashes:** JS exceptions, unhandled rejections, native Android/iOS crashes, Kotlin/Swift errors, RN bridge/runtime errors, JS and native stack traces, source maps, ProGuard/R8 mapping, dSYM symbolication, grouping/fingerprinting, dedup, prioritization, first/last seen, frequency, affected users/devices, assignment, resolution, regressions, ignore/mute.
- **B2. Performance:** cold/warm start, screen load, TTID/TTFD, navigation, slow/frozen frames, hangs, ANRs, main-thread blocking, memory, CPU, battery. Network: duration, success/failure, status, timeouts, DNS/connect time, transfer time, network type, slow endpoints, retries. Analytics: avg and p50/p90/p95/p99, regressions, comparisons by endpoint, screen, device, and OS. Which metrics are automatic and which need instrumentation.
- **B3. Session replay:** session identification, screen recording vs view-hierarchy snapshots, taps/scrolls/navigation, network and error correlation, timeline, search, sampling, on-error capture, retention, storage/bandwidth cost. Privacy: password/input/payment/PII masking, screenshot masking, consent, opt-out, retention. Compare native iOS, Android, RN, Expo, and Lynx separately.
- **B4. Tracing/APM:** trace/span IDs, propagation, HTTP instrumentation, custom spans, backend/DB correlation, waterfalls, sampling, search, slow transactions. OpenTelemetry vs a proprietary protocol. Correlation with Node/NestJS/Java/Kotlin backends.
- **B5. Logs and breadcrumbs:** structured log levels, console capture, navigation/network/state/device breadcrumbs, filtering, search, retention, log↔error correlation, efficient ingestion and indexing.
- **B6. Release health and OTA correlation (major differentiator):** shared release identity across native build, native version, runtime version, OTA release, channel, rollout %, and installed update, correlated with crashes, errors, performance, and replays. Release health dashboard: eligible devices, downloads, installs, failures, adoption, crash-free users/sessions, new issues, regressions, device/OS breakdown. Automated pause/rollback with confidence thresholds, minimum sample sizes, and false-positive prevention, and only when the adapter supports safe rollback.
- **B7. Product analytics** (separate module): custom events, screens, identified/anonymous users, user and event properties, DAU/WAU/MAU, session duration, retention, funnels, cohorts, feature adoption, segmentation, journeys, timelines, dashboards. Build in-house or adopt standards and pipelines?
- **B8. User feedback:** in-app bug reports, forms, screenshots, attachments, linking to sessions and errors, management, assignment.
- **B9. Alerting:** crash-rate, error-frequency, new-critical-issue, ANR-spike, slow-endpoint, regression, memory, OTA-install-failure, release-health, and custom thresholds. Email, Slack, Teams, Discord, webhooks, PagerDuty, GitHub, Jira. Dedup, routing, escalation, history.
- **B10. AI debugging (future):** summaries, stack explanations, root-cause suggestions, similar issues, regression analysis, crash patterns, perf recommendations, natural-language search, incident summaries, all grounded in real telemetry.
- **B11. Unified SDK:** proposed API `initialize, captureException, captureMessage, identifyUser, addBreadcrumb, startTransaction, startSpan, captureEvent, setTag, setContext, startSessionReplay, trackScreen, trackEvent, flush` (not necessarily identical on every platform). What's shared vs native, plus overhead, memory, battery, startup impact, and offline buffering.
- **B12. Backend:** high-throughput ingestion, validation, normalization, queues, dedup, stack processing, symbolication workers, traces, replay processing, aggregation, time-series, search, retention, sampling, compression, multi-tenancy. Evaluate PostgreSQL, ClickHouse, Redis, Kafka/Redpanda, S3, and OpenSearch against workload, cost, and operational complexity.
- **B13. Privacy/security:** PII detection, scrubbing, redaction, consent, data residency, tenant isolation, encryption at rest and in transit, ingestion auth and abuse prevention, rate limits, retention, deletion requests, GDPR, and **India DPDP Act 2023 + DPDP Rules**.
- **B14. Deliverables:** Sentry comparison, competitor matrix, framework capability matrix, SDK architecture, ingestion architecture, storage architecture, tracing, replay, grouping strategy, release health, OTA correlation, alerting, analytics, privacy model, cost at different telemetry volumes, MVP and enterprise roadmap.

### Unified product
- **Module A, OTA Cloud:** apps, builds, releases, environments, channels, deployments, artifacts, delta patches, staged rollouts, compatibility, rollbacks, OTA analytics.
- **Module B, Observability Cloud:** errors, crashes, performance, replay, tracing, logs, release health, product analytics, feedback, alerts, AI debugging.
- **Shared:** organization, project, application, platform, environment, device identity, native build identity, release identity, and user identity (where consent permits).

---

## Final report must contain
Executive summary · feasibility · framework capability matrix · competitor analysis · Delta source analysis · adapter architecture · backend architecture · SDK architecture · CLI architecture · ER diagram · infrastructure diagram · API design · threat model · store compliance · dashboard IA · cost and scale · differentiation · risks · POC roadmap · MVP scope · V1 roadmap · enterprise roadmap · tech stack · the full observability deliverables (B14).

Plus direct answers to: (1) Is it feasible? (2) Which frameworks genuinely support OTA? (3) Which allow only content/config updates? (4) Which require a new native build? (5) Build on Delta or our own engine? (6) Which components can be shared? (7) What should the initial architecture be? (8) Which framework first? (9) Realistic MVP timeline? (10) Biggest technical and business risks? (11) Best route to extensibility?
