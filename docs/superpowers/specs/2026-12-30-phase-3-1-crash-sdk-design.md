# Phase 3.1: crash SDK + ingest — design

Date: 2026-12-30. Branch: `phase-3-1-crash-sdk`. Overview: `2026-12-30-phase-3-observability-overview-design.md`.
Research: `docs/research/ota-platform/03-observability.md` (§2.3 ANR/hangs, §6 SDK, §7 ingest), REPORT §15.3, §16.2.

## Intent

Apps that use the platform report what went wrong on users' phones: native crashes, JavaScript
errors, frozen apps (Android ANRs, iOS hangs), and sessions, each tied to the exact store build and
OTA update the phone was running. This is the raw material for the rest of Phase 3: readable traces
(3.2), issues (3.3) and release health with auto-pause (3.4) all read what this build stores.

Success for this build: on the `examples/` apps (bare React Native with our engine, and Expo), a
deliberate JS error, native crash and freeze each show up on the server within one relaunch, with
the right store build and OTA update id, also after an OTA update has been applied. Then the same
on the free VM with the `test-ota` apps.

## Goals

1. A self-contained package **`@ota/observability`** for React Native and Expo. Its Android and iOS
   code lives inside the package folder (`sdk/observability/android`, `sdk/observability/ios`), so
   it installs from npm or a local path without reaching into the repo. (The Phase 2 RN SDK doesn't;
   this package must not repeat that.)
2. Capture:
   - **Android:** uncaught JVM exceptions (chain to the previous handler); native (NDK) crashes and
     ANRs on Android 11+ from `ApplicationExitInfo`, read on the next launch; a main-thread
     watchdog (5 s, foreground only, off while a debugger is attached) for ANRs below Android 11.
   - **iOS:** crashes through **KSCrash** (Mach exceptions, signals, NSException, C++), bundled as a
     dependency of the pod; a main-thread hang watchdog (2 s) reported as a non-fatal hang.
   - **JavaScript:** fatal and non-fatal errors from the global handler, unhandled promise
     rejections (Hermes), and `captureException` / `captureMessage` from app code. A fatal JS error
     is written to disk by native code before the previous handler runs (in release the previous
     handler kills the app).
3. **Breadcrumbs:** the last 100 per launch: app foreground/background, JS `console.warn/error`,
   OTA engine events (update downloaded, launched, rolled back), and `addBreadcrumb` from app code.
4. **Sessions:** start when the app comes to the foreground; end after 30 s in the background.
   Status `ok`, `errored` (had a non-fatal error), `crashed`, or `abnormal` (the next launch finds
   the process died without a crash report, such as an ANR kill). Stored only; release health (3.4)
   computes on them.
5. **Release identity on every event**, including native crashes before JS starts: app public id,
   platform, store build (version name + build number), runtime version, OTA update id
   (`embedded` when running the built-in bundle), channel, and install id.
   - With our RN engine: read from the engine in native code at app start; the install id is the
     engine's device id, so crashes join the existing update funnel.
   - With Expo: read expo-updates' launched update in native code at app start; the package
     generates its own random install id.
   - If identity can't be read natively, JS supplies it at init, and events recorded before that
     carry `identitySource: "late"` so 3.4 can exclude them.
6. **Offline queue:** events are written to disk first and sent on launch and on foreground, in
   batches, with exponential backoff; honour `Retry-After` on 429/503. Cap 10 MB and 72 h, oldest
   dropped first.
7. **Public API (JS):** `captureException`, `captureMessage`, `addBreadcrumb`, `setTag`,
   `setContext`, `flush`. No `init()` call is needed: configuration is native (below), so native
   crashes are caught before JS runs.
8. **Configuration**, the same way the OTA engine is configured:
   - Android manifest meta-data / iOS Info.plist: `dev.ota.serverUrl` / `OTAServerURL` (existing),
     `dev.ota.appId` / `OTAAppId` (existing), new `dev.ota.ingestKey` / `OTAIngestKey`.
   - Expo: a config plugin in the package writes those from `app.json` (`plugins`).
   - `ota init` adds the ingest key (and, for Expo, the plugin entry) when the package is installed.
   - No ingest key → the package does nothing and sends nothing.
9. **Ingest key:** one per app, public and write-only (it can only send events), created with the
   app, shown in the dashboard's app settings with a "regenerate" action (regenerating stops old
   builds from reporting; stated next to the button).
10. **Server ingest:** `POST /i/v1/envelope` on the API host, gzip JSON, at most 100 events and
    1 MB compressed per request. Responses: 200, 400 (bad shape), 401 (unknown or revoked key),
    413, 429 with `Retry-After`, 503 with `Retry-After` when storage is down. Rate limits per app
    and per install id with the existing limiter. Event ids come from the SDK; a resent event is
    stored once.
11. **Scrubbing (baseline):** the sender's IP address is never stored. Values under keys that look
    secret (`password`, `passwd`, `secret`, `token`, `authorization`, `cookie`, `api_key`, `apikey`,
    `session`) in contexts, tags and breadcrumb data are replaced with `[redacted]`, on the device
    and again on the server. Fuller privacy controls are build 3.7.
12. **Storage:** ClickHouse, behind one `EventStore` interface in the server; nothing else talks to
    ClickHouse. Every read takes the org id from the authenticated request, and every row has
    `org_id`. Default retention 30 days (TTL). Writes use ClickHouse async inserts with
    wait-for-ack, so a 200 means stored; no queue service.
13. **Seeing it work:** an org-member API `GET /v1/orgs/:org/projects/:project/apps/:app/events`
    (latest first, filter by type and OTA update, paged) and a "Recent events" table on the app
    page in the dashboard: time, type, message, platform, store build, OTA update. No grouping
    (that is 3.3).
14. **Production:** ClickHouse added to `infra/prod` with a 2 GB memory cap and the 30-day TTL;
    included in `up.sh`, health/readiness (`/health/ready` reports `events` when ClickHouse is
    down, but OTA delivery keeps working), smoke test and docs.
15. **Test harness:** both `examples/` apps get a "Crash test" screen with buttons: JS error, JS
    unhandled rejection, native crash, freeze 10 s. Device scripts (like the Phase 2 harnesses)
    trigger each on the Android emulator and iOS simulator, relaunch, and check the event on the
    local server, including once after an OTA update is running.

## Non-goals (later builds)

Symbolication / readable traces (3.2), grouping and issues (3.3), release-health numbers and
auto-pause (3.4), alerts (3.5), MCP (3.6), consent, user identity (`identifyUser`), deletion and
retention settings (3.7), performance, session replay, logs, MetricKit and Android out-of-memory
detection, Flutter, packaging for pure Kotlin/Swift apps (the native code is written without React
Native dependencies so this is packaging work later), backups of event data.

## Anti-goals (a failure even if everything else works)

- The SDK crashes or freezes the host app, or adds more than 5 ms to main-thread start-up.
- The OTA engine's own crash handling and health checks stop working (handlers must chain both ways).
- One org can read another org's events through any API.
- An event reports the wrong OTA update id (release health would blame the wrong update).
- OTA update delivery fails or slows down because ClickHouse is down or busy.

## Constraints

- Android minSdk 24; iOS 15+ (as the engine). Kotlin and Swift, no shared native code.
- The VM: about 6.4 GB RAM free, `/data` 5.4 GB free (Docker build cache can be pruned). Disk is the
  limit to watch.
- Local tests use `examples/expo-app` and `examples/rn-app`; `test-ota` apps only on the free VM.
- This Mac is Intel: simulator builds need `ARCHS=x86_64`, emulator builds `x86_64`.

## Approaches considered

- **Event storage:** A) ClickHouse on the same VM behind one interface (**chosen** in the
  overview); B) ClickHouse on a second free VM (isolation, but a private link and a second daily
  unseal/backup routine for traffic we don't have); C) Postgres only (simplest, but queries written
  twice and a migration mid-phase).
- **iOS crash capture:** A) bundle KSCrash (**chosen**: mature, MIT, works in the simulator);
  B) our own Mach/signal handlers (weeks of risky low-level work); C) MetricKit only (no simulator,
  no breadcrumbs or update context; a later addition to A).
- **Android:** one sensible way (platform handler + `ApplicationExitInfo` + watchdog below 11), no
  third-party code.
- **Write path:** ClickHouse async inserts with ack (**chosen**) instead of an in-process buffer
  (loses events on restart) or a queue service (another service on a small VM).

## Calls left to the builder

- Event JSON field names and the ClickHouse column layout, within the identity and size rules above.
- How the JS layer talks to native (TurboModule like the engine, or Expo Modules API), as long as one
  package works in both bare RN and Expo.
- Per-event size cap and how many threads a native crash report keeps (keep the crashing thread
  whole).
- Exact backoff numbers, limiter rates, and the dashboard table's styling (follow the existing app
  page).

## Settled after the builder check (all calls made by Claude; marked for review)

1. **Engine identity without reaching into the repo:** the RN engine (Android and iOS) gains one
   small public contract: at each launch decision it writes `ota/launch-identity.json` (update id or
   `embedded`, runtime version, channel, device id) in its own files folder. `@ota/observability`
   reads that file if present; no compile-time dependency between the packages. For Expo, the
   package reads expo-updates' launched update id natively; our Expo adapter serves the release id
   as the manifest id, so it matches the server's release ids.
2. **Identity is stamped when an event is written, never at send time.** A crash found on the next
   launch (KSCrash report, `ApplicationExitInfo`) gets the identity of the launch that died: the SDK
   keeps a per-launch identity record on disk keyed by process start, and pairs it with the report.
3. **Ingest key:** a column on `apps`, stored as is (it is public, like the app id, and must be
   shown again), generated with the app and back-filled for existing apps. The key alone identifies
   org, project and app; an app id in the payload that doesn't match is a 401. The dashboard is
   `dashboard/` (Next.js); the events API reuses the existing org-member guards and permissions.
4. **What reaches the server for native crashes:** a normalised stack per thread with raw addresses,
   plus the binary images (name, UUID / build id, load address) and the platform's exception fields;
   for JS, the Hermes stack text plus the OTA update id and bundle hash. Enough for 3.2 to
   symbolicate without re-ingest. Raw KSCrash JSON and tombstone protobufs are not sent.
5. **Start-up budget:** everything except installing handlers runs off the main thread. The harness
   logs the main-thread time of the SDK's start in a release build on the emulator and simulator and
   fails above 5 ms.
6. **Expo example:** `examples/expo-app` uses expo-updates against our Expo route and is built with
   prebuild (as in Phase 2), so a native module works; Expo Go is not supported.
7. **Readiness:** `/health/ready` reports `events` failing when ClickHouse is down. The server
   container's healthcheck doesn't use readiness, so OTA delivery keeps serving. UptimeRobot will
   flag it, which is wanted. ClickHouse data lives under `/data` and is left out of backups.
8. **Tests:** server tests use the real ClickHouse from the local compose stack (already in local
   infra and CI); no in-memory fake.
