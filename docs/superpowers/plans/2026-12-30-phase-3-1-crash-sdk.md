# Phase 3.1 Crash SDK + Ingest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** React Native and Expo apps report crashes, JS errors, ANRs/hangs and sessions, each tagged with the store build and OTA update, to a public write-only ingest endpoint that stores them in ClickHouse.

**Architecture:** A new self-contained package `sdk/observability` (`@ota/observability`) holds a JS layer, an Android library (RN-free core in `android/core`, RN bridge in `android/src`) and an iOS pod (RN-free core in `ios/Core` with KSCrash, bridge in `ios/RN`). Native code starts itself (Android `ContentProvider`, iOS `+load`), writes events to a disk queue and sends gzip envelopes. The server gets an ingest key per app, `POST /i/v1/envelope`, a scrubber, and an `EventStore` that is the only code talking to ClickHouse.

**Tech Stack:** NestJS + Fastify, Drizzle/Postgres, `@clickhouse/client`, ClickHouse 26.12, Kotlin (minSdk 24), Swift (iOS 15), KSCrash 2.x (SPM + CocoaPods), React Native 0.89 TurboModules, Expo 58 config plugin, Next.js dashboard, vitest, JUnit, XCTest.

**Spec:** `docs/superpowers/specs/2026-12-30-phase-3-1-crash-sdk-design.md` (overview: `2026-12-30-phase-3-observability-overview-design.md`).

## Global Constraints

- Package `@ota/observability` lives in `sdk/observability`; nothing in it may reference a path outside its own folder (no `../../sdk/android`-style paths).
- Android minSdk 24; iOS 15+; no shared native code between Kotlin and Swift.
- Config keys: Android `dev.ota.serverUrl`, `dev.ota.appId`, `dev.ota.ingestKey`; iOS `OTAServerURL`, `OTAAppId`, `OTAIngestKey`. No ingest key → the SDK does nothing and sends nothing.
- Envelope: `POST /i/v1/envelope`, header `x-ota-ingest-key`, JSON, optional `content-encoding: gzip`; at most 100 events and 1 MB compressed; per event at most 256 KB serialized.
- Responses: 200 `{accepted, dropped}`, 400, 401, 413, 429 + `Retry-After`, 503 + `Retry-After`.
- Breadcrumbs: last 100 per launch. Sessions end after 30 s in background. Statuses `ok | errored | crashed | abnormal`.
- Disk queue cap 10 MB and 72 h, oldest dropped first. Exponential backoff; honour `Retry-After`.
- Android ANR watchdog 5 s (below API 30 only, foreground only, off under debugger); iOS hang watchdog 2 s.
- Redacted keys (case-insensitive substring): `password`, `passwd`, `secret`, `token`, `authorization`, `cookie`, `api_key`, `apikey`, `session` → value `[redacted]`. The sender IP is never stored.
- ClickHouse retention 30 days (TTL); prod memory cap 2 GB; data under `/data`; not backed up.
- Main-thread start cost of the SDK ≤ 5 ms (release build); everything except installing handlers runs off the main thread.
- The SDK must never crash or block the host app; every native entry point catches everything.
- Local tests use `examples/rn-app` and `examples/expo-app`; this Mac is Intel (`ARCHS=x86_64`, `-PreactNativeArchitectures=x86_64`).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't run prettier on `server/drizzle/`.

## Spec corrections found while planning (rulings)

1. **Readiness vs. container health:** the spec says the server container's healthcheck doesn't use readiness; it does (`infra/prod/compose.yml`: healthy when ready or only `key_safe` failing). Task 13 changes it to also accept `events`, so ClickHouse down never marks the API unhealthy.
2. **Expo identity:** read from JS (`expo-updates` `Updates.updateId` / `isEmbeddedLaunch`) at module load and passed to native (`identitySource: "js"`); events written before that carry `identitySource: "late"` with `updateId: null`. The spec allows this fallback; native reading of expo-updates internals is avoided because its Swift classes aren't a stable public API.
3. **Android native (NDK) crash frames:** `ApplicationExitInfo` gives a tombstone protobuf only on API 31+; build 3.1 records the exit (signal, description, identity) without frames, and 3.2 adds tombstone frames. ANR traces (text) are parsed into frames in 3.1.
4. **`examples/expo-app` has no `expo-updates`**: Task 12 adds it and points it at the local server, as Phase 2 did for the test app.

## Review Focus

1. A crash in the window between an OTA update being applied and the next launch: the event must carry the update id of the process that crashed, not the current one (Task 7, 8, 9 tests on per-pid launch records).
2. A phone offline for days then online: queue respects 10 MB / 72 h, sends oldest-surviving first, never sends more than 100 events per request (Task 7 test).
3. A replayed or retried envelope: each event stored once even if the same envelope arrives twice (Task 4 test, reads use `FINAL`).
4. A gzip bomb or a 50 MB body: 413 without reading the whole body into memory (Task 4 test).
5. Another org's ingest key or member: no route returns an event across orgs (Task 4 and 5 isolation tests).

---

### Task 1: Ingest key per app

**Files:**
- Create: `server/drizzle/0019_ingest_keys.sql` (via `npx drizzle-kit generate --custom --name ingest_keys`), `server/test/ingest-key.test.ts`
- Modify: `server/src/db/schema/tenancy.ts` (apps), `server/src/db/definer.ts`, `server/src/projects/catalog.service.ts` (+ app view type), the apps controller (regenerate route), `server/src/ids.ts`

**Interfaces:**
- Produces: column `apps.ingest_key text not null unique`; `newIngestKey(): string` → `oik_` + 32 base62 chars; `deviceResolveIngestKey(db, key): Promise<{orgId, projectId, appId, publicId, platforms} | null>` (SQL function `device_resolve_ingest_key(p_key text)`, security definer, granted to `ota_app` only, same pattern as `device_resolve_app`); app view field `ingestKey: string`; `POST /v1/orgs/:org/projects/:project/apps/:app/ingest-key/regenerate` (`@Requires('app.write')`) → `{ ingestKey }`.

- [ ] **Step 1: Write failing tests** in `ingest-key.test.ts`: (a) a created app's view has `ingestKey` matching `/^oik_[0-9A-Za-z]{32}$/`; (b) two apps get different keys; (c) `deviceResolveIngestKey` returns the app's ids for its key and `null` for `oik_` + 32 zeros; (d) regenerate returns a new key, the old key resolves to `null`, the new one resolves; (e) a member with only read access gets 403 on regenerate; (f) migration back-fills keys for apps created before it (insert a row with the column default path in the migration test helper, or assert every existing app has a non-null key after migrate).
- [ ] **Step 2: Run** `pnpm --filter @ota/server exec vitest run test/ingest-key.test.ts` — Expected: FAIL (no `ingestKey`).
- [ ] **Step 3: Implement** schema column, custom migration (add nullable column, back-fill with `'oik_' || <32 random base62>` per row using `gen_random_bytes`, set not null + unique, create function + grants), `newIngestKey`, catalog insert, view field, definer wrapper, regenerate route with an audit event `app.ingest_key_regenerated`.
- [ ] **Step 4: Run** the test file and `pnpm --filter @ota/server exec vitest run test/catalog.test.ts test/device-resolve.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): ingest key per app`.

### Task 2: ClickHouse plumbing and EventStore

**Files:**
- Create: `server/src/events/clickhouse.ts`, `server/src/events/event-store.ts`, `server/src/events/events.module.ts`, `server/clickhouse/0001_events.sql`, `server/clickhouse/0002_sessions.sql`, `server/src/events/migrate.ts`, `server/test/event-store.test.ts`
- Modify: `server/src/config.ts`, `server/package.json` (`@clickhouse/client`, script `ch:migrate`), `server/src/health/ready.controller.ts`, `server/test/health-ready.test.ts`, `server/test/global-setup.ts`, `infra/.env.example`, `scripts/setup-env.sh`

**Interfaces:**
- Produces: config `clickhouse: { url, user, password, database }` from `CLICKHOUSE_URL` (default `http://127.0.0.1:8123`), `CLICKHOUSE_USER` (`ota`), `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE` (`ota`; tests `ota_test`).
- `interface EventStore { insertEvents(rows: EventRow[]): Promise<void>; insertSessions(rows: SessionRow[]): Promise<void>; listEvents(orgId: string, q: { appId: string; type?: string; updateId?: string; before?: string; limit: number }): Promise<EventRow[]>; ping(ms: number): Promise<void> }`, provided under token `EVENT_STORE`.
- `EventRow` = `{ orgId, projectId, appId, eventId, type, level, timestamp, receivedAt, platform, nativeVersion, nativeBuild, runtimeVersion, updateId, channel, installId, identitySource, exceptionType, exceptionValue, mechanism, handled, message, payload }` (payload = scrubbed event JSON string). `SessionRow` = identity fields + `{ sessionId, seq, status, startedAt, durationMs, errors, receivedAt }`.
- Readiness `Dependency` gains `'events'`.

Tables: `events` `ReplacingMergeTree(received_at)`, `PARTITION BY toYYYYMM(timestamp)`, `ORDER BY (org_id, app_id, timestamp, event_id)`, `TTL toDateTime(timestamp) + INTERVAL 30 DAY`, `payload String CODEC(ZSTD(3))`, low-cardinality strings for type/level/platform/mechanism/identity_source. `sessions` `ReplacingMergeTree(seq)`, `ORDER BY (org_id, app_id, session_id)`, same TTL on `started_at`. Inserts use `async_insert=1, wait_for_async_insert=1`. Reads use `FINAL` and always `WHERE org_id = {orgId:UUID}`. `migrate.ts` creates the database if missing, a `schema_migrations` table, and applies `server/clickhouse/*.sql` in order once.

- [ ] **Step 1: Write failing tests**: (a) insert two events for org A and one for org B; `listEvents(A, {appId})` returns only A's, newest first; (b) inserting the same `eventId` twice returns it once; (c) `type` and `updateId` filters; (d) `before` + `limit` pages; (e) sessions: two rows with seq 1 and 2 for one session → a `FINAL` count query returns status of seq 2 (expose `latestSession(orgId, sessionId)` for the test only through the store's test helper, not the interface); (f) readiness returns 503 with `failing: ['events']` when the store's `ping` rejects (inject a store with a rejecting ping), while database/storage pass.
- [ ] **Step 2: Run** `pnpm --filter @ota/server exec vitest run test/event-store.test.ts test/health-ready.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** config, client wrapper, SQL files, migrate script (global-setup runs it against `ota_test`), store, module, readiness check.
- [ ] **Step 4: Run** the two files, then `pnpm --filter @ota/server exec vitest run test/config.test.ts test/startup.test.ts` — Expected: PASS; the server still starts with ClickHouse stopped (`startup.test.ts` case: start with an unreachable `CLICKHOUSE_URL`, `/health` 200, `/health/ready` 503 failing `events`).
- [ ] **Step 5: Commit** `feat(server): ClickHouse event store`.

### Task 3: Envelope schema, scrubber, shared test vectors

**Files:**
- Create: `server/src/ingest/envelope.ts`, `server/src/ingest/scrub.ts`, `server/test/ingest-envelope.test.ts`, `sdk/test-vectors/observability/README.md`, `sdk/test-vectors/observability/{js-error,native-crash-ios,anr-android,session,scrub-in,scrub-out}.json`

**Interfaces:**
- Produces the wire format all SDKs write (TypeScript `zod` schema is the source of truth):

```ts
Envelope = { sdk: { name: string; version: string }; sentAt: string; events: Event[] } // 1..100 events
Event = {
  eventId: uuid; type: 'crash'|'error'|'anr'|'hang'|'message'|'session'; timestamp: ISO; level: 'fatal'|'error'|'warning'|'info';
  identity: { appId; platform: 'android'|'ios'; nativeVersion; nativeBuild; runtimeVersion: string|null;
              updateId: string|null /* 'embedded' or a release id */; channel: string|null; installId;
              identitySource: 'native'|'js'|'late'|'unknown' };
  exception?: { type; value; mechanism: 'jvm'|'ndk'|'anr'|'signal'|'mach'|'nsexception'|'cpp'|'js'|'js_promise'|'hang'; handled: boolean };
  threads?: { id: string; name?: string; crashed: boolean; frames: { function?; module?; file?; line?; column?; address?; inApp?: boolean }[] }[];
  images?: { name; uuid; loadAddress; size? }[];
  jsStack?: string; bundle?: { updateId: string|null; hash?: string };
  message?: string; breadcrumbs?: { timestamp; category; message; data?: Record<string, unknown> }[]; // ≤ 100
  tags?: Record<string,string>; contexts?: Record<string, Record<string, unknown>>;
  device?: { model; osVersion; arch };
  session?: { sessionId; seq: number; status: 'ok'|'errored'|'crashed'|'abnormal'; startedAt; durationMs; errors: number };
}
```
- `parseEnvelope(json: unknown): { ok: true; envelope } | { ok: false; error: string }`; `scrubEvent(e: Event): Event` (redacts per Global Constraints in `tags`, `contexts`, `breadcrumbs[].data`, recursively, and drops any `ip`/`ipAddress` key anywhere).

- [ ] **Step 1: Write failing tests**: every vector file in `sdk/test-vectors/observability` except `scrub-*` parses; an envelope with 101 events fails; unknown `type` fails; `scrubEvent(scrub-in)` deep-equals `scrub-out` (vector contains nested `contexts.auth.accessToken`, `tags.session_id`, breadcrumb `data.Authorization`, and `contexts.net.ip`).
- [ ] **Step 2: Run** `pnpm --filter @ota/server exec vitest run test/ingest-envelope.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** schema and scrubber; write the vectors (README states they are the contract for Kotlin and Swift tests).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): envelope schema, scrubber and test vectors`.

### Task 4: Ingest endpoint

**Files:**
- Create: `server/src/ingest/ingest.controller.ts`, `server/src/ingest/ingest.module.ts`, `server/test/ingest.test.ts`
- Modify: `server/src/delivery/rate-limit.ts` (limits), `server/src/app.module.ts`

**Interfaces:**
- Consumes: `deviceResolveIngestKey` (Task 1), `EVENT_STORE` (Task 2), `parseEnvelope`/`scrubEvent` (Task 3).
- Produces: `POST /i/v1/envelope` (`@Public()`). `DeviceLimits` gains `ingestPerApp: 6000`, `ingestPerInstall: 30`, `ingestPerIp: 600` (per minute; the per-install key is `appId + first event's installId`).

Behaviour: 401 for missing/unknown key or any event whose `identity.appId` ≠ the key's app public id or `identity.platform` not in the app's platforms; route body limit 1 MB (raw); gzip inflated with a 10 MB output cap (stream, abort → 413); 400 on schema failure; events over 256 KB serialized are dropped and counted; `session` events go to `insertSessions`, others to `insertEvents`; `receivedAt` set by the server; store failure → 503 + `Retry-After: 60`; limiter hit → 429 + `Retry-After`.

- [ ] **Step 1: Write failing tests**: valid gzip envelope → 200 `{accepted: 3, dropped: 0}` and `listEvents` sees them with `orgId` of the key's app; same envelope twice → still 3 stored; wrong key 401; key of app X with `identity.appId` of app Y (same org) 401; 2 MB body 413; gzip bomb (1 KB that inflates past 10 MB) 413 in under 1 s; 300 KB event dropped (`dropped: 1`); a scrubbed field is `[redacted]` in stored `payload`; payload never contains the request IP (send `x-forwarded-for: 203.0.113.9`, assert not in payload); store whose insert throws → 503 with `retry-after`; 31st request in a minute for one install → 429; isolation: org B's member listing events never sees org A's (covered with Task 5 route) — here assert `orgId` on stored rows equals the key's org.
- [ ] **Step 2: Run** `pnpm --filter @ota/server exec vitest run test/ingest.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `test/device-rate-limit.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): crash ingest endpoint`.

### Task 5: Events API and dashboard

**Files:**
- Create: `server/src/events/events.controller.ts`, `server/test/events-routes.test.ts`, `dashboard/components/recent-events.tsx`, `dashboard/components/ingest-key.tsx`, dashboard tests next to existing ones
- Modify: `dashboard/app/o/[org]/p/[project]/a/[app]/page.tsx`, `dashboard/app/o/[org]/p/[project]/a/[app]/settings/page.tsx`, `dashboard/lib/types.ts`

**Interfaces:**
- Produces: `GET /v1/orgs/:org/projects/:project/apps/:app/events?type=&updateId=&before=&limit=` (`@Requires('org.read')`, limit default 50, max 200) → `{ items: EventView[], nextBefore: string|null }`, `EventView = { eventId, type, level, timestamp, platform, nativeVersion, nativeBuild, updateId, message, exceptionType, exceptionValue }` (no payload).

- [ ] **Step 1: Write failing tests**: route returns newest first and pages with `nextBefore`; org B member gets 404 for org A's app; unknown app 404; dashboard: `RecentEvents` renders a row with time, type, message, platform, `nativeVersion (nativeBuild)`, update id (`built-in` for `embedded`), and an empty state "No events yet"; `IngestKey` shows the key, and "Regenerate" asks for confirmation with the text "Builds with the old key stop reporting." before calling the route.
- [ ] **Step 2: Run** `pnpm --filter @ota/server exec vitest run test/events-routes.test.ts` and `pnpm --filter @ota/dashboard test` — Expected: FAIL.
- [ ] **Step 3: Implement** (dashboard follows `funnel.tsx` / `release-table.tsx` styling and `use-api.ts`).
- [ ] **Step 4: Run** both — Expected: PASS.
- [ ] **Step 5: Commit** `feat: events API, recent events table, ingest key settings`.

### Task 6: Engine launch identity file

**Files:**
- Create: `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/LaunchIdentity.kt`, `sdk/ios/Sources/OTASDK/LaunchIdentity.swift`, tests in `sdk/android/ota-sdk/src/test/...` and `sdk/ios/Tests/OTASDKTests/`
- Modify: `OtaEngine.kt` (`decideLaunch`), `OTAEngine.swift` (`decideLaunch`)

**Interfaces:**
- Produces file `<otaDir>/launch-identity.json` (Android `filesDir/ota`, iOS `Application Support/ota`), written atomically (temp + rename) right after each launch decision, including the fallback-to-built-in path: `{ "v": 1, "pid": <int>, "updateId": "<id>" | "embedded", "runtimeVersion": "...", "channel": "...", "deviceId": "..." }`. Contract documented in `sdk/test-vectors/observability/README.md`.

- [ ] **Step 1: Write failing tests**: `LaunchIdentity.write(dir, …)` then read back equals input; write over an existing file replaces it; a write failure (read-only dir) doesn't throw.
- [ ] **Step 2: Run** `cd sdk/android && ./gradlew :ota-sdk:test` and `cd sdk/ios && swift test` — Expected: FAIL.
- [ ] **Step 3: Implement** and call from both `decideLaunch`s (device id: the engine's stored id, created if missing).
- [ ] **Step 4: Run** both — Expected: PASS, existing engine tests still pass.
- [ ] **Step 5: Commit** `feat(sdk): engine writes launch identity for the crash SDK`.

### Task 7: Android core (RN-free)

**Files:**
- Create under `sdk/observability/android/core/src/main/kotlin/dev/ota/observability/`: `ObsConfig.kt`, `Event.kt` (model + JSON writer), `Scrubber.kt`, `Breadcrumbs.kt`, `DiskQueue.kt`, `Identity.kt`, `Sender.kt`, `Obs.kt` (facade); tests under `sdk/observability/android/core/src/test/kotlin/...`
- Create: `sdk/observability/android/core/build.gradle.kts`; Modify: `sdk/android/settings.gradle.kts` (`include(":ota-observability-core")` with `projectDir = file("../observability/android/core")`)

**Interfaces:**
- `ObsConfig.fromManifest(context): ObsConfig?` (null when `dev.ota.ingestKey` missing).
- `Identity`: `resolve(pid: Int): EventIdentity` — engine file if its pid matches (`identitySource "native"`), else the JS-set identity for this pid (`"js"`), else `updateId null, "late"`; `setFromJs(identity)`; launch records `obs/launches/<pid>.json` (keep newest 5); `forPid(pid): EventIdentity?` for exits found on the next launch (`"unknown"` when missing).
- `DiskQueue(dir, maxBytes = 10 MB, maxAgeMs = 72 h)`: `add(json: String)`, `batch(max = 100): List<Entry>`, `remove(entries)`; trims oldest first.
- `Sender(config, queue, http)`: `flush()` gzip POST; 200 removes batch; 400/413 drops batch (logs); 401 stops sending for this launch; 429/503 waits `Retry-After`; network error → backoff 30 s doubling to 1 h.
- OTA breadcrumbs: at start, if the engine file's `updateId` differs from the previous launch record, add breadcrumb `{category: "ota", message: "launched <new> (was <old>)"}`; `Sessions` (Task 8) adds `app` breadcrumbs `foreground` / `background`.
- `Obs.capture(event: Event)` writes to the queue synchronously (used by crash handlers) — never throws.

- [ ] **Step 1: Write failing JVM tests**: event JSON for each `sdk/test-vectors/observability/*.json` shape round-trips through the server's field names (load vector, build the same event in Kotlin, compare JSON trees); `Scrubber` turns `scrub-in` into `scrub-out`; `Breadcrumbs` keeps the last 100; `DiskQueue` drops oldest beyond 10 MB, drops entries older than 72 h, `batch()` returns ≤ 100 oldest-first; a changed engine `updateId` between two launch records yields one `ota` breadcrumb; `Identity.resolve` picks engine file only when pid matches, JS identity otherwise, `late` when neither; `forPid` returns the record written by an earlier "process"; `Sender` against a fake HTTP: 429 with `Retry-After: 120` schedules next try ≥ 120 s, 200 empties the batch, 401 stops.
- [ ] **Step 2: Run** `cd sdk/android && ./gradlew :ota-observability-core:test` — Expected: FAIL.
- [ ] **Step 3: Implement** (no RN imports; `org.json` + `HttpURLConnection` like the engine).
- [ ] **Step 4: Run** — Expected: PASS; `./gradlew ktlintCheck` clean.
- [ ] **Step 5: Commit** `feat(observability): Android core`.

### Task 8: Android capture, sessions, auto-start

**Files:**
- Create in `.../core/.../`: `CrashHandler.kt`, `ExitInfoReader.kt`, `AnrWatchdog.kt`, `AnrTraceParser.kt`, `Sessions.kt`, `ObsInitProvider.kt`; `sdk/observability/android/core/src/main/AndroidManifest.xml` (provider, `exported=false`, authority `${applicationId}.ota-observability`); tests

**Interfaces:**
- Consumes: Task 7 facade.
- `CrashHandler.install(previous)`: writes a `crash` event (`mechanism jvm`, all threads, crashing thread whole) then calls `previous`.
- `ExitInfoReader.read(source, lastSeenTimestamp)`: API 30+, `REASON_CRASH_NATIVE` → `crash` `mechanism ndk` (no frames, description + signal), `REASON_ANR` → `anr` with frames from `AnrTraceParser.parse(text)` (main thread `"main"` frames from `at pkg.Class.method(File.java:12)` lines), each with `Identity.forPid(pid)`; `REASON_CRASH` ignored (already caught in-process); records the newest timestamp seen.
- `AnrWatchdog` only when `SDK_INT < 30`: posts to main every 1 s, reports `anr` (non-fatal) after 5 s blocked, foreground only, skipped if `Debug.isDebuggerConnected()`.
- `Sessions`: start on first activity resumed; end 30 s after last activity paused; `errored` on handled error; `crashed` written by the crash path; on next launch a session without end and without a crash → `abnormal`. Each change is a `session` event with increasing `seq`.
- `ObsInitProvider.onCreate`: on main thread only installs `CrashHandler` and lifecycle callbacks; queue load, exit-info reading, sending go to one background executor; logs `OTA_OBS_START mainMs=<n>`.

- [ ] **Step 1: Write failing tests** (JVM, fakes for `ApplicationExitInfo` source and clock): crash handler writes the event and calls the previous handler exactly once, even when writing throws; exit reader maps native crash and ANR with the dead pid's identity and doesn't re-report an exit already seen; ANR parser extracts the main thread frames from `sdk/test-vectors/observability/anr-trace.txt` (add the file); watchdog reports after 5 s blocked and not at 4 s; sessions: background 31 s → ended `ok`; handled error → `errored`; unfinished session found next launch → `abnormal`.
- [ ] **Step 2: Run** `./gradlew :ota-observability-core:test` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(observability): Android crash, ANR and session capture`.

### Task 9: iOS core with KSCrash

**Files:**
- Create: `sdk/observability/ios/Package.swift` (target `OTAObservabilityCore`, dependency KSCrash via SPM `https://github.com/kstenerud/KSCrash` pinned to the latest 2.x tag found at execution, recorded in the ledger), `sdk/observability/ios/Core/{ObsConfig,Event,Scrubber,Breadcrumbs,DiskQueue,Identity,Sender,CrashReporter,KSCrashConverter,HangWatchdog,Sessions,Obs}.swift`, `sdk/observability/ios/Tests/OTAObservabilityCoreTests/*`, fixture `sdk/test-vectors/observability/kscrash-report.json`

**Interfaces:**
- Same names and behaviour as Tasks 7–8 (Swift spelling): `ObsConfig.fromInfoPlist()`, `Identity.resolve(pid:)` (engine file at `Application Support/ota/launch-identity.json`), `DiskQueue`, `Sender`, `Obs.capture(_:)`.
- `CrashReporter.install()`: KSCrash with monitors Mach, signal, NSException, C++; `userInfo` updated with the resolved identity whenever it changes, so a report carries the identity of the process that crashed; on start, pending KSCrash reports → `KSCrashConverter.convert(report) -> Event` (`crash`, mechanism from the report, threads with raw addresses, images with UUID and load address) → queue → delete report.
- `HangWatchdog`: main-thread ping, non-fatal `hang` after 2 s blocked, foreground only.
- `Sessions` as Android (app state notifications).

- [ ] **Step 1: Write failing tests**: vector round-trips as Task 7; scrubber vector; queue limits; identity selection; sender retry; `KSCrashConverter` on the fixture yields `type crash`, `mechanism signal` (fixture is a SIGSEGV), crashed thread first with addresses, ≥ 1 image with UUID, and the `userInfo` identity; hang watchdog fires at 2 s not 1.5 s; sessions cases as Task 8.
- [ ] **Step 2: Run** `cd sdk/observability/ios && swift test` — Expected: FAIL.
- [ ] **Step 3: Implement** (all public entry points wrap in `do/catch` and never trap).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(observability): iOS core with KSCrash`.

### Task 10: JS package, RN bridges, Expo plugin

**Files:**
- Create: `sdk/observability/package.json` (`@ota/observability`, `files`: `dist`, `src`, `android`, `ios`, `app.plugin.js`, `OtaObservability.podspec`; `codegenConfig` name `OtaObservabilitySpec`, Android package `dev.ota.observability.reactnative`), `src/NativeObservability.ts`, `src/core.ts`, `src/index.ts`, `test/core.test.ts`, `app.plugin.js`, `test/plugin.test.ts`, `android/build.gradle` (library; `sourceSets.main.java.srcDirs += ['core/src/main/kotlin']`, manifest from `core/src/main`), `android/src/main/java/dev/ota/observability/reactnative/ObservabilityModule.kt` + package, `ios/RN/ObservabilityModule.mm` (+ `+load` that starts `Obs`), `ios/RN/ObservabilityBridge.swift`, `OtaObservability.podspec` (`source_files` `ios/Core/**/*.swift`, `ios/RN/**/*.{h,m,mm,swift}`; `s.dependency "KSCrash", "<same 2.x pin>"`; iOS 15.1)
- Modify: `pnpm-workspace.yaml` if needed, root `tsconfig`/turbo config to include the package

**Interfaces:**
- Native module methods: `captureEvent(json: string): void`, `setIdentity(json: string): void`, `addBreadcrumb(json: string): void`, `writeFatalSync(json: string): void` (synchronous, writes to disk before returning), `flush(): Promise<void>`.
- JS API: `captureException(error: unknown, ctx?: { tags?; contexts? })`, `captureMessage(message: string, level?)`, `addBreadcrumb({ category, message, data? })`, `setTag(key, value)`, `setContext(name, obj)`, `flush()`.
- `core.ts` `createObservability(native, errorUtils, hermes, console, expoUpdates?)`: installs a global handler that builds a JS error event (`jsStack`, `bundle.updateId`), calls `writeFatalSync` when fatal, then calls the previous handler (so `@ota/react-native`'s `installCrashHandler` still runs, whichever installed first); Hermes promise-rejection tracking → `mechanism js_promise`; wraps `console.warn/error` into breadcrumbs (without changing output); when `expo-updates` is present, calls `setIdentity` with `updateId` (`isEmbeddedLaunch` → `'embedded'`) and `channel`.
- `app.plugin.js`: Expo config plugin taking `{ ingestKey }`; adds `dev.ota.ingestKey` meta-data and `OTAIngestKey` plist key; leaves existing `dev.ota.*` keys alone.

- [ ] **Step 1: Write failing tests** (vitest with fakes): fatal JS error → `writeFatalSync` called once with a `crash`-less `error` event of level `fatal`, `mechanism js`, then the previous handler called with the same error; non-fatal → `captureEvent` with level `error`; promise rejection → `js_promise`; previous handler still called if native throws; `console.error('x')` → breadcrumb and the original console called; expo-updates `{ updateId: 'r1', isEmbeddedLaunch: false, channel: 'production' }` → `setIdentity` with `updateId: 'r1'`; embedded → `'embedded'`; plugin adds both keys and keeps an existing `dev.ota.appId`; `package.json` `files` contains no path starting with `..`.
- [ ] **Step 2: Run** `pnpm --filter @ota/observability test` — Expected: FAIL.
- [ ] **Step 3: Implement** JS, bridges, podspec, gradle, plugin.
- [ ] **Step 4: Run** the tests, `pnpm --filter @ota/observability typecheck lint build`, and `cd sdk/observability && npm pack --dry-run | grep -E 'android/core|ios/Core|app.plugin.js'` — Expected: PASS, and the packed file list shows the native core folders.
- [ ] **Step 5: Commit** `feat(observability): React Native package and Expo plugin`.

### Task 11: CLI init and doctor

**Files:**
- Modify: `cli/src/core/native-config.ts` (`ingestKey: 'OTAIngestKey'`), `cli/src/commands/init.ts`, `cli/src/commands/doctor.ts`, `cli/test/init.test.ts`, `cli/test/doctor.test.ts`

**Interfaces:**
- Consumes: app view `ingestKey` (Task 1).
- When `package.json` depends on `@ota/observability`: RN → the ingest key line is included with the existing `dev.ota.*` meta-data / plist output; Expo → `app.json` gets `["@ota/observability", { "ingestKey": "<key>" }]` in `plugins` if missing (key updated if different). `ota doctor` reports `✓ observability: ingest key matches` / `✗ … missing or different (run ota init)` only when the package is installed.

- [ ] **Step 1: Write failing tests** for the four cases (RN with package, Expo with package, Expo already has plugin with an old key → updated, project without package → no change) and the two doctor lines.
- [ ] **Step 2: Run** `pnpm --filter @ota/cli exec vitest run test/init.test.ts test/doctor.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): ota init and doctor set up crash reporting`.

### Task 12: Example apps and device proof

**Files:**
- Create: `examples/rn-app/src/CrashTest.tsx`, `examples/expo-app/src/app/crash-test.tsx`, `poc/obs-e2e/run-android.sh`, `poc/obs-e2e/run-ios.sh`, `poc/obs-e2e/README.md`, `docs/research/poc/phase-3-1-crash-sdk.md`
- Modify: both examples' `package.json` (`@ota/observability: workspace:*`; expo-app also `expo-updates`), native config of each (ingest key from a local seeded app), expo-app `app.json` (updates URL to the local server, plugin)

**Interfaces:**
- Crash test buttons, each with a stable `testID`: `crash-js` (throws in an event handler → fatal), `reject-js` (unhandled promise rejection), `crash-native` (Android: `throw RuntimeException` on main via a debug native method on the module, `ObservabilityModule.crashForTest()` compiled only when the app's meta-data `dev.ota.obsTestHooks=true`; iOS: `ObservabilityModule.crashForTest()` raising `SIGSEGV`-equivalent via `kill(getpid(), SIGSEGV)`, same gate), `freeze` (blocks main 10 s via `ObservabilityModule.freezeForTest(10000)`, same gate).
- Scripts: seed a local org/app (reuse `infra/prod/seed.mjs` pattern or the server test helpers' API), build release for the emulator/simulator, install, tap each button via `adb shell input`/`xcrun simctl` deep link (`otaexample://crash-test?action=<id>`), relaunch, poll `GET …/events` until the event appears (timeout 90 s), assert type, mechanism, `nativeVersion`, `updateId`; for `rn-app`, publish an OTA update with `ota release --deploy`, relaunch until running it, repeat `crash-js` and assert `updateId` equals the release id; read `OTA_OBS_START mainMs` from logs and fail above 5.

- [ ] **Step 1: Write the scripts with their assertions first and run** `bash poc/obs-e2e/run-android.sh rn-app` — Expected: FAIL (no crash screen yet).
- [ ] **Step 2: Implement** the screens, deep link, test hooks gate and example config.
- [ ] **Step 3: Run** `run-android.sh rn-app`, `run-android.sh expo-app`, `run-ios.sh rn-app`, `run-ios.sh expo-app` — Expected: every case `ok`, `mainMs ≤ 5`; record results in `docs/research/poc/phase-3-1-crash-sdk.md`.
- [ ] **Step 4: Run** `cd examples/rn-app/android && ./gradlew assembleDebug` and the CI iOS build command — Expected: build succeeds (CI parity).
- [ ] **Step 5: Commit** `test: crash test screens and device proof for the crash SDK`.

### Task 13: Production stack, CI and docs

**Files:**
- Modify: `infra/prod/compose.yml` (service `clickhouse` pinned `clickhouse/clickhouse-server:26.12`, volume on `/data` docker root, `max_server_memory_usage` 2 GB via a config file `infra/prod/clickhouse/memory.xml`, healthcheck; `db-init` also runs `node dist/events/migrate.js`; server env `CLICKHOUSE_*`; server healthcheck accepts `failing` ⊆ `{key_safe, events}`), `infra/prod/setup.sh` (generate `CLICKHOUSE_PASSWORD`), `infra/prod/.env.prod.example`, `infra/prod/smoke.sh` (POST a 1-event envelope with a seeded app's key → 200; then the events API lists it), `infra/prod/test-scripts.sh` (new `setup.sh` key), `infra/test-compose.sh` (pinned image, no public port), `infra/prod/README.md`, `.github/workflows/ci.yml` (`pnpm --filter @ota/server ch:migrate` after `db:migrate`; Android job runs `:ota-observability-core:test`; iOS job runs `swift test` in `sdk/observability/ios`), `docs/ROADMAP.md` (3.1 status line)

- [ ] **Step 1: Write failing checks**: `infra/test-compose.sh` asserts the prod `clickhouse` image is pinned and has no `ports`; `test-scripts.sh` asserts `setup.sh` generates `CLICKHOUSE_PASSWORD` (long, plain); a server test asserts the healthcheck expression in `compose.yml` treats `["events"]` and `["key_safe","events"]` as healthy and `["database"]` as unhealthy (extract the `node -e` body and run it against a fake server).
- [ ] **Step 2: Run** `bash infra/test-compose.sh && bash infra/prod/test-scripts.sh` — Expected: FAIL.
- [ ] **Step 3: Implement** compose, setup, smoke, README, CI.
- [ ] **Step 4: Run** the two scripts, then locally `docker compose -f infra/prod/compose.yml --env-file infra/prod/.env.prod config -q` — Expected: PASS. Then on the free VM (after `docker builder prune -f` to free disk): `bash infra/vm/deploy.sh phase-3-1-crash-sdk` → smoke green; install the `test-ota` apps with the package and confirm one JS error each reaches `api.thedev.dpdns.org`. Record in the write-up.
- [ ] **Step 5: Commit** `feat(infra): ClickHouse in production, CI and docs for the crash SDK`.

## Final checks (after Task 13)

- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` — Expected: all pass.
- `cd sdk/android && ./gradlew test ktlintCheck` and `cd sdk/observability/ios && swift test` and `cd sdk/ios && swift test` — Expected: pass.
- Pre-push secret scan from the earlier builds — Expected: no hits.
