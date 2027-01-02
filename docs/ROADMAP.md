# Platform Roadmap

- **Written:** 2026-12-22
- **Source:** [research report](research/ota-platform/REPORT.md). This roadmap turns the report into a build order for **one developer working with Claude Code**.
- **Status:** living document. Each phase gets its own detailed design and plan when we start it, not before.

## How we work (two-person team)

| Who | Does |
|---|---|
| **You** | Decide scope; run apps on real phones (Android and iOS); hold Apple/Google developer accounts, cloud accounts and signing keys; legal review, emails to vendors, design partners; review and merge every change |
| **Claude** | Writes code and tests (backend, CLI, Kotlin, Swift, TypeScript, dashboard), designs, plans, research checks, reviews |

Rules that come from being two people:
1. **Local first, no cloud accounts needed yet.** Phases 0–2 run on your Mac with Docker Compose: PostgreSQL, Valkey, MinIO (S3-compatible) and open-source ClickHouse. Hosting is chosen before the beta (options: a VPS, Neon/Supabase, Cloudflare R2 or Backblaze B2 + Bunny, or AWS). Storage and CDN sit behind interfaces, so switching is a config change. No Kubernetes, no Kafka, no microservices.
2. **One phase at a time.** No parallel workstreams. Finish, measure, then decide the next phase.
3. **A framework counts as supported only when its proof of concept passes** the lifecycle tests: check, verify, install, activate, health check, rollback, plus tamper, replay and freeze.
4. **Real devices are the bottleneck.** Anything touching phones needs you to run it. Plan around that.
5. **Security isn't deferred.** Signing, signature checks and tenant isolation are in from the first working version.

## The phases at a glance

| Phase | What ships | Exit criteria | Duration (estimate) |
|---|---|---|---|
| **0. Setup** | Accounts, repo layout, CI, test devices, legal kick-off | You can build and run a demo Expo app and a bare RN app on your phones from CI | 1–2 weeks |
| **1. Proofs of concept** | Expo update server prototype, RN update engine prototype, measurements | All three POCs pass (below) | 6–10 weeks |
| **2. OTA MVP (private beta)** | Expo + bare RN updates, backend, CLI, basic dashboard | 3–5 design-partner apps updating in production, zero bricked apps | 4–6 months |
| **3. Observability MVP** | Crash and error SDKs, release health per OTA update, auto-pause, read-only MCP | Auto-pause proven on real partner traffic | 4–6 months |
| **4. V1** | One expansion at a time: Capacitor, native content, Flutter tiers 0–1, AI/RAG, performance and replay | Each item ships behind its own POC | 6–12 months, ordered by demand |
| **5. Enterprise** | SSO, data residency, self-hosting, BYO models | First paying enterprise customer asks for it | Only when demanded |

**Calendar if we start in January 2027 and you work on this full-time** (an assumption): POCs done by about March, OTA beta by about **August–October 2027**, observability by about **early-to-mid 2028**. Part-time roughly doubles these. These are ranges, not promises; Phase 1 results will tighten them.

```mermaid
gantt
    dateFormat  YYYY-MM
    axisFormat  %b %Y
    section Build
    0 Setup                 :p0, 2027-01, 2w
    1 Proofs of concept     :p1, after p0, 9w
    2 OTA MVP (beta)        :p2, after p1, 5M
    3 Observability MVP     :p3, after p2, 5M
    4 V1 (one at a time)    :p4, after p3, 9M
```

---

## Phase 0: Setup (1–2 weeks)

- **Repo layout:** one monorepo (pnpm workspaces), with folders `server/`, `cli/`, `sdk/android/`, `sdk/ios/`, `sdk/react-native/`, `dashboard/`, `poc/` and `docs/`.
- **CI:** GitHub Actions runs lint and tests on every push, plus Android and iOS builds of the demo apps.
- **Your checklist:**
  - Apple Developer Program and Google Play Console accounts
  - Docker Desktop, Android Studio, Xcode (no cloud accounts needed until the beta)
  - at least one Android phone below Android 13 and one above; one iPhone
- **Kick off now (these take weeks to come back):**
  - lawyer review of Apple guideline 2.5.2 and DPDP/GDPR
  - email Cloudflare about R2 terms for large update files
  - email Shorebird about a Flutter partnership
  - start a list of possible design partners

## Phase 1: Proofs of concept (6–10 weeks)

Throwaway code in `poc/`. The goal is answers, not product. Order is chosen so the riskiest, MVP-blocking questions go first.

| # | POC | Question it answers | Pass criteria |
|---|---|---|---|
| 1 | **Expo update server** | Can our TypeScript server update a stock Expo app with no client fork? | Stock `expo-updates` updates, applies bsdiff patches, verifies RSA signatures and rolls back, across 2–3 Expo SDK versions |
| 2 | **RN update engine** (Kotlin + Swift) | Can our own engine update a bare RN app safely? | Download → Ed25519 check → install → activate → crash on launch → automatic rollback, on both platforms. Survives killing the app mid-download. Zero bricks across a fault-injection run (target: 500 runs) |
| 3 | **Measurements** | Are patches worth it? Which signing algorithm? | Hermes patch size compared with full bundles across about 10 real release pairs; Ed25519 library size on Android below 13 vs native P-256. Decide both |
| 4 | Thin backend + CLI spike | Does one release model feed both the Expo server and the RN engine? | The same release record serves both clients; a second CLI plug-in can be added without touching the CLI core |

**POC 1 outcome (2026-12-23): PASS, 36/36.** Our own server fully serves stock `expo-updates` (SDK 56–58, Android and iOS): updates, bsdiff patches, RSA signature rejection, rollback, crash recovery, server-down. For the MVP: upload each build's embedded bundle so first updates can be patches, and the CDN must vary on `A-IM`/`Expo-Current-Update-Id`. See [`docs/research/poc/poc-1-expo-update-server.md`](research/poc/poc-1-expo-update-server.md).

**POC 2 outcome (2026-12-24): GO, bare React Native is in the MVP.** Our own Kotlin + Swift engine updated a stock RN 0.89.1 app (Hermes, New Architecture, release builds): 16/16 goal experiments passed, and 500 fault-injection runs (Android 17, Android 11, iOS 26.5) gave **0 bricks**. The torture test found two engine bugs, both fixed (health clock timed from process start, which could brick an app; cleanup deleting the running update), and the final review three more (unsafe update ids on Kotlin, `markHealthy` during a newer install, overlapping checks). For the MVP: design for false rollbacks (2 quick closes of a good update before its health mark roll it back: 1 in 71 harsh `quick_kill` runs), report every automatic rollback with its reason, keep the torture harness in CI on a slow emulator, and settle BouncyCastle vs P-256 in POC 3 (BouncyCastle is 3.48 MB of dex without R8). See [`docs/research/poc/poc-2-rn-update-engine.md`](research/poc/poc-2-rn-update-engine.md).

**POC 3 outcome (2026-12-24): patches YES, signing stays Ed25519.** Measured on 10 release-to-release updates (13 consecutive releases) of Bluesky's open-source app (Expo 54–58 / React Native 0.81–0.88, each built with its own `hermesc`): a bsdiff patch built with `hermesc -base-bytecode` is a median **13.8%** of the brotli full bundle (6.1–24.0%; rule: ship iff < 30%), about 1 MB instead of 7.5 MB. Plain bsdiff (38.7%) fails, so the pipeline must compile each release against its patch base; a chained patch measured 8.3%. React Native minor upgrades changed Hermes's bytecode version and broke patching entirely (2 of 12 pairs; the old app can't load the new bundle), so patches never cross a runtime version. With R8, BouncyCastle is **36 KB** of dex (not POC 2's 3.48 MB) and Ed25519 verifies in **3.3 ms** on the API 30 emulator: keep Ed25519; Expo stays RSA, so the platform manages two key types. For the MVP: build patches at publish time (bsdiff took 15–134 s per bundle), make each release's `-base-bytecode` build its one canonical binary (full download and next base), keep each store build's embedded bundle as a base, always keep the full bundle as a fallback, boot a `-base-bytecode` build in a real app before the patch worker depends on it, and measure `bspatch` on real low-end phones. See [`docs/research/poc/poc-3-measurements.md`](research/poc/poc-3-measurements.md).

**POC 4 outcome (2026-12-25): PASS, one release model feeds both device protocols.**
- **One model, two protocols:** a framework-neutral model (`apps`/`releases`/`artifacts`/`deployments` in Postgres, content-addressed blobs in SeaweedFS) served the stock `expo-updates` client and POC 2's engine through two thin facades. Each facade signs its own reply: RSA for Expo, Ed25519 for native.
- **One record, both facades:** a test fetched one release row through both, with both signatures verified and identical bytes.
- **Real apps:** on the Android 17 emulator, the Expo SDK 58 app and the bare RN app each installed a release, rolled back and re-released from the one backend (8/8).
- **Extensibility:** a third adapter (`adapter-web`) was added with an empty diff over the CLI core and the backend.
- **For the MVP:**
  - **Signing keys:** decide where they live before designing the release pipeline. Server-side signing is what lets facades translate one record. Customer-held keys would mean the CLI signs each protocol's manifest at publish time.
  - **Engine URLs:** version the engine's URL layout together with `native-v1`.
  - **Adapters:** ship them as compiled npm packages.
  - **Expo:** support runtime-version policies.

See [`docs/research/poc/poc-4-release-model.md`](research/poc/poc-4-release-model.md).

Deferred to before their V1 slot (not MVP-blocking): Lynx, native Kotlin/Swift content, Flutter content.

**Decision gate:** if POC 2 can't hit zero bricks, the MVP becomes **Expo only** and the RN engine moves to V1.

## Phase 2: OTA MVP, private beta (4–6 months)

Production code, written test-first. Built in this order, so something usable exists early:

1. **Backend core:** organizations, projects, apps, environments, channels, users and roles (owner/admin/developer/viewer), API tokens, audit log. Postgres row-level security so customers can't see each other's data.
2. **Release pipeline:** builds and runtime versions, uploads, the release record, the patch worker, signed manifests with a sequence number (no expiry: keys are customer-held), local SeaweedFS delivery (hosting chosen at beta operations).
3. **Expo adapter:** the Expo protocol server from POC 1, rebuilt properly on the release pipeline.
4. **CLI:** `login`, `init`, `release`, `deploy`, `rollout`, `rollback`, `keys`, `doctor`, plus a GitHub Actions setup command. Signing keys stay with the customer (the CLI or CI signs); cloud key storage (KMS) comes later.
5. **RN engine + SDK:** the Kotlin/Swift engine from POC 2, hardened, with a thin React Native wrapper.
6. **Dashboard (minimal):** apps, releases, rollout slider, pause/rollback button, update funnel (downloaded → installed → failed), team.
7. **Beta operations:** pick hosting (VPS / managed Postgres / R2 or AWS), one region, backups, monitoring, status page, docs site, Stripe billing at the end of the beta.

**Phase 2.1 status (2026-12-25): backend core merged in PR #6.** `server/` has Google, GitHub and email + password sign-in (verification, reset, TOTP two-factor), organizations → projects → apps → environments → channels, the four roles, invitations, CLI (device flow) and CI tokens, public signing keys, an append-only audit log, and two-wall tenant isolation (a membership check, then forced row-level security), with minimal auth pages in `dashboard/`. 1533 server tests pass against real Postgres and Mailpit; CI passed and the dashboard smoke steps were run by hand. Design: [`docs/superpowers/specs/2026-12-25-phase-2-backend-core-design.md`](superpowers/specs/2026-12-25-phase-2-backend-core-design.md).

**Phase 2.2 status (2026-12-26): release pipeline merged in PR #7.** Release drafts with upload links into staging, commit checks of the customer-signed description and rollback command (Ed25519 for React Native, RSA for Expo) against the app's active key and the draft byte for byte, channel deployments with rollout percentage, pause and rollback, the device lookup, and a bsdiff patch worker. Design: [`docs/superpowers/specs/2026-12-25-phase-2-release-pipeline-design.md`](superpowers/specs/2026-12-25-phase-2-release-pipeline-design.md).

**Phase 2.3 status (2026-12-26): Expo adapter merged in PR #8.** A stock `expo-updates` client checks `GET /v1/expo/<app id>/manifest` (environment and channel from the `expo-channel-name` header) and downloads files from `GET /v1/assets/<app id>/<sha256>`, with bsdiff patches for the launch file. The server relays the customer-signed manifest and rollback bytes and signs nothing: no update is an empty 204. Design: [`docs/superpowers/specs/2026-12-26-phase-2-expo-adapter-design.md`](superpowers/specs/2026-12-26-phase-2-expo-adapter-design.md).

**Phase 2.4 status (2026-12-26): CLI merged in PR #9.** `ota login` (browser device flow), `init`, `keys init|list|rotate` (customer-held keys: Ed25519 for React Native, RSA plus a certificate for Expo), `release` (build, upload missing files, sign locally, commit; `--deploy`), `deploy`, `rollout`, `pause`, `resume`, `rollback`, project checks in `doctor`, and `ci github`. CI tokens stay creatable from a fresh dashboard session only, so `ota ci github` writes the workflow and says where to get the token. Design: [`docs/superpowers/specs/2026-12-26-phase-2-cli-design.md`](superpowers/specs/2026-12-26-phase-2-cli-design.md).

**Phase 2.5 status (2026-12-26): React Native engine merged in PR #10.** The server answers the native engine at `GET /v1/native/<app id>/manifest` (the customer-signed release or rollback, or 204). The Kotlin and Swift engines speak that protocol, refuse any release or rollback whose signed sequence number isn't higher than the last one accepted (per app and runtime version), choose the bundle once per process when React Native starts, and on Android 11+ don't count a launch the user closed as a crash. `ota init` and `ota keys init` print the native settings and `ota doctor` checks them. Patches for React Native come in a later build. Design: [`docs/superpowers/specs/2026-12-26-phase-2-rn-engine-design.md`](superpowers/specs/2026-12-26-phase-2-rn-engine-design.md).

**Phase 2.6 status (2026-12-27): dashboard merged in PR #11.** Projects, apps and releases (newest first, "Load more"), a deployments panel per environment / channel (rollout slider applied with Apply, Pause/Resume, Rollback behind a confirm that asks for the channel's name on production, Deploy from a release), release detail with the update funnel (offered → downloads → running → failed, counted on the server from the update checks and file requests both clients already make, kept 90 days), app settings (setup values, signing keys), CI tokens (created in the dashboard, shown once) and the team page. A local Playwright run drives the whole flow with the CLI. Hosting note for build 7: the dashboard and the API must share one site (for example `app.<domain>` and `api.<domain>`) because of the session cookie. Design: [`docs/superpowers/specs/2026-12-27-phase-2-dashboard-design.md`](superpowers/specs/2026-12-27-phase-2-dashboard-design.md).

**Phase 2.7a status (2026-12-28): local production stack built, awaiting review and merge.** Build 7 split in two: 7a runs the platform as a production Docker Compose stack on the Mac (Caddy routing `app.` / `api.` / `s3.` / `docs.ota.localhost`, the API and dashboard images, Postgres, SeaweedFS, a one-shot database init, Mailpit), with secrets generated into a git-ignored file, a readiness route, backups with a restore test on a throwaway stack, and the docs site. The dashboard browser run and the React Native device run pass against it. 7b moves the same stack to the VM (`thedev.dpdns.org`, Cloudflare Tunnel, real email, off-site backups, status page). See [`infra/prod/README.md`](../infra/prod/README.md) and [`docs/research/poc/phase-2-7a-prod-stack.md`](research/poc/phase-2-7a-prod-stack.md).

**Managed signing (2026-12-28):** new apps get a signing key held by OpenBao (transit, non-exportable); the CLI keeps no private key. Locally and in CI OpenBao runs in dev mode (in-memory). **Build 7b must run OpenBao in non-dev mode** on the VM: persistent storage, an unseal procedure, a scoped token for the API (not root), and encrypted off-site backups of its storage, tested by a restore.

**Recovery keys (2026-12-28):** each organization can register two offline recovery files (two holders). They vouch for each app's managed key (React Native: our key certificates with serials phones enforce; Expo: X.509 chains expo-updates 58 validates, 1-year signing certificates), so a stolen or lost key is replaced with `ota recovery rotate`, without a store release. **Build 7b must back up the `recovery_keys` table with the database** (it holds only public halves, but losing it breaks certify and rotate).

**Phase 2.7b status (2026-12-29): live on the VM, awaiting review and merge.** The stack runs on an Instabox VM behind one Cloudflare Tunnel at `app.` / `api.` / `s3.` / `docs.thedev.dpdns.org`, with OpenBao in production mode (Raft, 3 offline unseal shares, root revoked, scoped tokens), daily backups including OpenBao and a weekly restore test (tried hourly, run when due, since the free VM is off part of each day), Brevo email on port 2525, and UptimeRobot on `/health/ready`. An Expo release built on the Mac reached an emulator through the live server, signed by OpenBao, and rolled back. Off-site backups are ready but not switched on. Results: `docs/research/poc/phase-2-7b-go-live.md`.

**Not in the MVP:** Capacitor, Lynx, native content, Flutter, observability, AI, SSO, multiple regions, a self-hosted option.

## Phase 3: Observability MVP (4–6 months)

- Crash and error SDKs for Android, iOS and RN/Expo: crashes, JS errors, ANRs and hangs, breadcrumbs, sessions, offline queue.
- Symbol uploads through the CLI: source maps, R8 mappings, dSYMs.
- Ingest into ClickHouse; issues with grouping; "resolved in OTA update".
- **Release health per OTA update** and **auto-pause** of bad rollouts. Rollback stays manual.
- Alerts by email, Slack and webhook.
- **Read-only MCP server** plus a pause tool, and a local `ota mcp`.
- Privacy basics: data scrubbing, consent, deletion, retention, Apple privacy manifest.

**Phase 3.1 status (2026-12-31): crash SDK and ingest built, on branch `phase-3-1-crash-sdk`.** A new package, `@ota/observability`, for bare React Native and Expo catches JS errors and unhandled promises, Android crashes and ANRs, and iOS crashes (KSCrash) and hangs, with breadcrumbs, sessions and an offline queue. Every report carries the store build and the OTA update it ran. The server takes reports at `/i/v1/envelope` with a public ingest key per app, scrubs them (IP addresses are never stored) and keeps them in ClickHouse for 30 days; the app page lists recent events. Start-up cost under 5 ms on both platforms. Device proof and results: [`docs/research/poc/phase-3-1-crash-sdk.md`](research/poc/phase-3-1-crash-sdk.md). Next: readable stack traces (symbol uploads).

## Phase 4: V1, one item at a time (ordered by demand)

Each item gets a short POC first, then its own design and plan.

| Item | Why / when |
|---|---|
| **Capacitor adapter** | Appflow users must move by 2027-12-31. As a two-person team we'll likely miss most of that window; take it only if design partners ask |
| **AI layer** | MCP write tools with dashboard approval, RAG issue summaries, release-regression analysis |
| **Native Kotlin/Swift content and server-driven UI** | Low effort, reuses the engine |
| **Flutter tiers 0–1** | Crash monitoring, then content/config/rfw updates; "bring your own Shorebird" after |
| **Performance monitoring and session replay** | Larger builds; needs ClickHouse load testing |
| **Lynx adapter** | Only if its POC passes and someone asks for it |
| **Key rotation without a new app, auto-advancing rollouts, opt-in auto-rollback** | OTA hardening |

## Phase 5: Enterprise (when customers ask)

SSO/SAML, audit export, data residency regions (EU/India), self-hosted install, bring-your-own AI model, SOC 2. Not planned ahead of real demand.

---

## Ongoing (every phase)

- **Weekly:** a short review of what shipped, what's blocked and what's next, with this file updated.
- **Before each phase:** a design session, a written design and a step-by-step plan.
- **Security:** a threat-model check whenever signing, auth or delivery changes.
- **Watch list:** Expo SDK releases (protocol drift), MCP spec changes, Apple/Google policy updates, DPDP commencement dates.

## Biggest risks for a two-person team

| Risk | What we do |
|---|---|
| Too much scope for two people | Strict phase order; the MVP is Expo + RN only; cut, don't add |
| A bug in the update engine leaves apps unable to start | POC 2 fault-injection gate; staged rollouts by default; the bundle shipped in the store build is never deleted |
| Real-device testing is slow | Emulators for most tests; real devices for each release candidate |
| Price competition (Bitrise free up to 100K users) | Sell what others don't have: multiple frameworks, crash-aware rollouts, stronger security |
| Burnout or stalling | Design partners from Phase 2 keep the work tied to real users |
