# 03 — Mobile Observability Module (Part B, B1–B14)

- **Research date:** 2026-12-22
- **Scope:** Brief Part B (B1–B14). The OTA side (Part A) is covered in other documents. Where this document touches OTA it only covers *correlation* with OTA releases.
- **Phase:** Research only. All interfaces below are design sketches, not implementation.

## Legend (applies to every statement)

| Tag | Meaning |
|---|---|
| **[V]** | Verified fact. A primary-source URL (official docs, spec, legal text, pricing page, or source file at a pinned commit) is given inline. |
| **[A]** | Assumption. Plausible but not verified against a primary source in this session, or an estimate. |
| **[P]** | Proposed design. Our recommendation, not a fact about the world. |

### Source snapshot (repos read, shallow clones, content treated as data)

| Repo | Commit (HEAD on 2026-12-22) | License (from LICENSE file) |
|---|---|---|
| getsentry/sentry-react-native (`@sentry/react-native` 8.40.2) | `863b4897` | MIT [V] |
| getsentry/sentry-cocoa (latest released 9.36.0) | `78c8409d` | MIT [V] |
| getsentry/sentry-java (latest released 8.69.1) | `9540d234` | MIT [V] |
| getsentry/relay | `3521af1f` | FSL-1.1-Apache-2.0 [V] |
| getsentry/symbolicator | `786db621` | FSL-1.1-MIT [V] |
| getsentry/sentry | `a358f8d8` | FSL-1.1-Apache-2.0 [V] |
| lynx-family/lynx | `1edcfc97` | Apache-2.0 [V] |

Source links below use `https://github.com/<repo>/blob/<commit>/<path>`.

---

## 1. Executive summary

1. **[P] Build our own pipeline. Don't fork Sentry's server.** Sentry's server, Relay, and Snuba are FSL-1.1-Apache-2.0, and Symbolicator is FSL-1.1-MIT. FSL forbids a "Competing Use", meaning a commercial product that "offers the same or substantially similar functionality" ([V] [sentry LICENSE.md](https://github.com/getsentry/sentry/blob/a358f8d8b691f79910569fd19ef745195535d909/LICENSE.md)). A Sentry-class SaaS is exactly that. Each version does convert to Apache-2.0 or MIT two years after release ([V] [symbolicator LICENSE.md "Grant of Future License"](https://github.com/getsentry/symbolicator/blob/786db6219bdefbea95f32cd6f1d6005d85499feb/LICENSE.md)), so versions released two or more years ago become usable. Sentry's **SDKs are MIT** ([V] license table above), so we can study, vendor, or fork them, with attribution.
2. **[P] Wire protocol: hybrid.** Use OTLP/HTTP (protobuf) for spans, logs, and metrics. OTLP is stable for traces, metrics, and logs ([V] [OTLP spec](https://opentelemetry.io/docs/specs/otlp/)). Use purpose-built endpoints for crash reports and attachments, replay segments, and session aggregates, because the mobile OTel semantic conventions are still at "Development" status ([V] [semconv/mobile](https://opentelemetry.io/docs/specs/semconv/mobile/)). Use W3C `traceparent` everywhere ([V] [W3C Trace Context REC](https://www.w3.org/TR/trace-context/)).
3. **[P] The differentiator is OTA-aware release health.** Sentry's RN SDK records Expo Updates `update_id`, `channel`, and `runtime_version` only as event context and tags. The release stays `bundle@version+build` ([V] [expocontext.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/expocontext.ts), [release.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/release.ts)). For CodePush, Sentry tells users to add the label as a tag manually ([V] [Sentry CodePush docs](https://docs.sentry.io/platforms/react-native/sourcemaps/uploading/codepush/)). We would make *(native build × OTA update × channel × rollout cohort)* a first-class key for sessions, crashes, perf, and replays, and drive statistically guarded auto-pause and auto-rollback from it.
4. **[P] Storage:** ClickHouse for events, spans, logs, and sessions; S3 for replay segments, raw crash payloads, and debug files; Postgres for metadata, issues, and assignment; Kafka (MSK) or Redpanda only from about 100M events/month; Redis for quotas and dedup. The MVP at 1M–10M events/month can run without Kafka.
5. **[A]/[V] Cost:** At about 100M events and 1M replays per month, our estimated AWS + ClickHouse Cloud infrastructure is **≈ $1.7k–2.1k/month**. Sentry Team list price for similar volume is **≈ $3.5k/month** and Datadog is **≈ $4.9k/month** (arithmetic in §17). Replay storage and S3 request counts dominate at scale.
6. **[V] Privacy:** India's DPDP Rules 2025 were notified on 13 Nov 2025, and the core obligations commence 18 months after publication ([V] [DPDP Rules 2025, G.S.R. 846(E)](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf)). Reports of a compressed timeline exist but are unresolved (§16). GDPR Arts. 5, 17, 25, 28, 32, 33, and 44 drive the design: scrubbing at the edge, on by default, with per-tenant residency.

---

## 2. Sentry deep dive (B14: Sentry comparison)

### 2.1 Licensing and what it means for us

| Component | License | Implication for us |
|---|---|---|
| Mobile SDKs (RN, Cocoa, Java/Android, Dart, Capacitor) | MIT [V] (LICENSE files at pinned commits; sentry-dart and sentry-capacitor via GitHub API `license.spdx_id = MIT`) | **[P]** We may read, fork, or vendor them with attribution. A real option is an SDK that also emits Sentry envelopes. |
| Sentry server, Relay, self-hosted, Snuba | FSL-1.1-Apache-2.0 [V] ([sentry LICENSE.md](https://github.com/getsentry/sentry/blob/a358f8d8b691f79910569fd19ef745195535d909/LICENSE.md), [relay LICENSE.md](https://github.com/getsentry/relay/blob/3521af1f4fcd49200584fe53444d910eb70c2e9d/LICENSE.md), [snuba LICENSE.md](https://raw.githubusercontent.com/getsentry/snuba/master/LICENSE.md)) | Internal use is allowed. Offering it as a competing commercial service is not. Each version becomes Apache-2.0 on its second anniversary [V] ([fsl.software](https://fsl.software/)). |
| Symbolicator | FSL-1.1-MIT [V] | Same restriction. Converts to MIT after two years. **[P]** We can study the design and reimplement it, or use the parts that have converted. Legal review is required. |
| Historic | Sentry used BSL before FSL [A] (not re-verified this session) | Older BSL versions have their own change dates. Legal review needed if we reuse anything. |

**[P] Conclusion:** Treat Sentry's backend as a reference architecture only. Using a version that is two or more years old (e.g. the Symbolicator crates `symbolicator-native`, `symbolicator-js`, `symbolicator-proguard` [V] ([crates dir](https://github.com/getsentry/symbolicator/tree/786db6219bdefbea95f32cd6f1d6005d85499feb/crates))) is legally possible under the future-license grant, but it needs counsel sign-off. It also means running two-year-old code, which costs us security fixes.

### 2.2 SDK architecture observed in source

- **[V] RN SDK = JS layer + native SDKs.** Native release info is fetched via `NATIVE.fetchNativeRelease()` and becomes `release = ${id}@${version}+${build}`, `dist = ${build}`, unless the user set `release` or `dist` ([release.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/release.ts)).
- **[V] JS-thread hang tracking** is implemented as a *native* watchdog, "because no JavaScript runs while the thread is blocked". Default timeout is 2 s, minimum 0.25 s ([jsHangTracking.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/jsHangTracking.ts)).
- **[V] Expo Updates integration:**
  - `expoContextIntegration` attaches an `ota_updates` context containing `update_id`, `channel`, `runtime_version`, `is_embedded_launch`, `is_emergency_launch`, `emergency_launch_reason`, `launch_duration`, and `created_at`. It pushes the same context to the native layer, "so native errors and crashes have the same context as JS errors". It adds tags `expo.updates.update_id`, `expo.updates.channel`, and `expo.updates.runtime_version`, and captures a warning event on an emergency launch ([expocontext.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/expocontext.ts)).
  - `expoUpdatesListener` turns the expo-updates state machine (checking, available, downloading, pending, checkError, downloadError, rollback) into breadcrumbs and spans ([expoupdateslistener.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/expoupdateslistener.ts)).
- **[V] EAS Update source maps:** uploaded with `npx @sentry/expo-upload-sourcemaps dist`. "Uploaded source maps have no associated releases" because one update can apply to several releases. Matching relies on Debug IDs ([Sentry Expo source maps](https://docs.sentry.io/platforms/react-native/sourcemaps/uploading/expo/)).
- **[V] CodePush:**
  - Sentry recommends `Sentry.setTag` for the CodePush label and warns against initializing the SDK from `codePush.getUpdateMetadata`, because early errors would be lost.
  - Bundle and source map are uploaded together for Debug-ID matching. Sentry CLI ≥ 4.7.0 is required for Hermes ([Sentry CodePush docs](https://docs.sentry.io/platforms/react-native/sourcemaps/uploading/codepush/)).
  - The `RewriteFrames` integration strips the CodePush path suffix from frames ([rewriteframes.ts](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/integrations/rewriteframes.ts)).
- **[V] Release/dist docs:** Release is set in `init` (`"my-project-name@2.3.12"`, `dist: "52"`). With custom values, automatic source map upload no longer works ([RN releases](https://docs.sentry.io/platforms/react-native/configuration/releases/)).

**[V] Gap we exploit:** in Sentry, the OTA update is a *tag*, not a release dimension, so release health (crash-free sessions) is computed per native release, not per OTA update. This follows from the code above and the sessions spec, where `attrs.release` is the only release key ([develop: sessions](https://develop.sentry.dev/sdk/telemetry/sessions/)).

### 2.3 ANR and app-hang detection

| Platform | Mechanism | Source |
|---|---|---|
| Android < 11 | Watchdog thread (v1). Main thread blocked > 5 s (default `anrTimeoutIntervalMillis = 5000`). Reported as `mechanism:ANR`. Suppressed while a debugger is attached. | [V] [SentryAndroidOptions.java L44](https://github.com/getsentry/sentry-java/blob/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-core/src/main/java/io/sentry/android/core/SentryAndroidOptions.java), [ANRWatchDog.java](https://github.com/getsentry/sentry-java/blob/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-core/src/main/java/io/sentry/android/core/ANRWatchDog.java), [docs](https://docs.sentry.io/platforms/android/configuration/app-not-respond/) |
| Android ≥ 11 | On the next launch, `ActivityManager.getHistoricalProcessExitReasons` is read and `REASON_ANR` entries become events (`mechanism:AppExitInfo`). Only the latest one is enriched with breadcrumbs. ANR profiling starts after 300 ms of blocking (SDK ≥ 8.69.0). Foreground and background system-frame-only ANRs are fingerprinted separately. | [V] [AnrV2Integration.java](https://github.com/getsentry/sentry-java/blob/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-core/src/main/java/io/sentry/android/core/AnrV2Integration.java), [ApplicationExitInfoHistoryDispatcher.java](https://github.com/getsentry/sentry-java/blob/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-core/src/main/java/io/sentry/android/core/ApplicationExitInfoHistoryDispatcher.java), [docs](https://docs.sentry.io/platforms/android/configuration/app-not-respond/) |
| Android 17 (API 37)+ | Platform adds `ApplicationExitInfo.getAnrInfo()` (type, timeout, user perceptibility) and `registerAnrWarningListener()` (best-effort early warning). Sentry already has `AnrWarningListenerIntegration.java` in source. | [V] [developer.android.com ANR](https://developer.android.com/topic/performance/vitals/anr), [sentry-android-core dir](https://github.com/getsentry/sentry-java/tree/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-core/src/main/java/io/sentry/android/core) |
| iOS/tvOS | Watchdog thread `io.sentry.AppHangTracker`. `appHangTimeoutInterval` default 2.0 s. Fires at about 1.2× the interval. V2 (default since 9.0.0) separates "Fully Blocked" from "Non Fully Blocked". A fatal hang killed by the watchdog is reported on the next launch. Sentry recommends migrating to its MetricKit integration; the current hang integration is slated for removal in v10. | [V] [Options.swift L540–558](https://github.com/getsentry/sentry-cocoa/blob/78c8409d724cb0050bffd68769cda5576b4af52e/Sources/Swift/Options.swift), [docs](https://docs.sentry.io/platforms/apple/configuration/app-hangs/) |
| RN JS thread | Native watchdog on the JS thread, 2 s default. | [V] (§2.2) |

### 2.4 Mobile session replay: capture and masking

- **[V] Capture = screenshots, not a DOM/rrweb tree.**
  - Android has `PixelCopyStrategy` and `CanvasStrategy` ([screenshot dir](https://github.com/getsentry/sentry-java/tree/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-replay/src/main/java/io/sentry/android/replay/screenshot)). Frames are encoded to H.264 (`MIMETYPE_VIDEO_AVC`) in `SimpleVideoEncoder` and shipped as `replay_video` envelope items ([SimpleVideoEncoder.kt](https://github.com/getsentry/sentry-java/blob/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-replay/src/main/java/io/sentry/android/replay/video/SimpleVideoEncoder.kt), [Relay item types](https://github.com/getsentry/relay/blob/3521af1f4fcd49200584fe53444d910eb70c2e9d/relay-server/src/envelope/item/item_type.rs)).
  - iOS uses a pixel buffer and AVAssetWriter path in `SentryPixelBuffer.swift` and `SentryOnDemandReplay.swift` ([SessionReplay dir](https://github.com/getsentry/sentry-cocoa/tree/78c8409d724cb0050bffd68769cda5576b4af52e/Sources/Swift/Integrations/SessionReplay)).
- **[V] Masking = view-hierarchy traversal, then redact regions drawn over the screenshot on device.**
  - iOS: `SentryUIRedactBuilder` with class-based ignore and redact lists. It matches SwiftUI internals by class string plus layer type ([SentryUIRedactBuilder.swift](https://github.com/getsentry/sentry-cocoa/blob/78c8409d724cb0050bffd68769cda5576b4af52e/Sources/Swift/Core/Tools/ViewCapture/SentryUIRedactBuilder.swift)).
  - Android: `MaskRenderer.kt` and the Compose `SentryLayoutNodeHelper` ([util dir](https://github.com/getsentry/sentry-java/tree/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry-android-replay/src/main/java/io/sentry/android/replay/util)).
- **[V] Defaults:**
  - RN mobile replay defaults are `maskAllText: true`, `maskAllImages: true`, `maskAllVectors: true`, `screenshotStrategy: 'pixelCopy'`, `enableViewRendererV2: true` ([mobilereplay.ts L306–312](https://github.com/getsentry/sentry-react-native/blob/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/replay/mobilereplay.ts)).
  - Android masks text and images by default. `EditText` is masked as text. Instance and class mask/unmask are available (`android:tag="sentry-mask"`, `Modifier.sentryReplayMask()`). The Canvas strategy *always* masks all text, inputs, and images. Custom views, maps, and canvas content are **not** masked automatically ([Android replay privacy](https://docs.sentry.io/platforms/android/session-replay/privacy/)).
- **[V] Parameters (sentry-java):** 1 fps default, MEDIUM quality, 30 s error buffer, 5 s segments, 60 min max session ([SentryReplayOptions.java L116–144](https://github.com/getsentry/sentry-java/blob/9540d2345b7aac2793b0e96486e8e87b3bb7fb74/sentry/src/main/java/io/sentry/SentryReplayOptions.java)).
- **[V] Session semantics:** the same `replay_id` continues if the app returns within 30 s. Session sampling is evaluated before on-error sampling ([RN session replay](https://docs.sentry.io/platforms/react-native/session-replay/)).
- **[V] Measured overhead (Pixel 2XL, Android 11, Pocket Casts):** +10 MB memory, CPU 36→42%, 55→54 fps, +6 ms cold start, about **7 KB/s** network ([overhead](https://docs.sentry.io/platforms/android/session-replay/performance-overhead/)).
- **[V] Protocol:** `replay_event` and `replay_recording` travel in the same envelope. Segments are sent every 5 s in session mode. Max 60 min. Buffer mode keeps 30 s ([develop: replays](https://develop.sentry.dev/sdk/telemetry/replays/)).

### 2.5 TTID / TTFD and mobile vitals

- **[V] Android (platform definition):** TTID is the time to the first frame, including process init, activity creation, and the first draw. The framework reports it automatically. TTFD is the time until the app calls `reportFullyDrawn()`. With no call, there is no TTFD ([developer.android.com launch-time](https://developer.android.com/topic/performance/vitals/launch-time)).
- **[V] Sentry Android:**
  - TTID span `ui.load.initial-display` starts at launch for the first Activity, or at the previous Activity's `onPause`, and ends at the first frame.
  - TTFD `ui.load.full-display` is opt-in and ended by `Sentry.reportFullyDisplayed()`. It times out at 25 s with `DEADLINE_EXCEEDED`.
  - Cold start means "the system's process has not, until this start, created the app's process". Warm start is anything else ([Android auto-instrumentation](https://docs.sentry.io/platforms/android/tracing/instrumentation/automatic-instrumentation/)).
- **[V] Sentry RN:** TTID is measured from the React Navigation dispatch to "the next frame after the native Screen component initialization is rendered". TTFD comes from the `<TimeToFullDisplay record>` component or `reportFullyDisplayed()`, with a 30 s deadline ([RN time-to-display](https://docs.sentry.io/platforms/react-native/tracing/instrumentation/time-to-display/)).
- **[V] Sentry vitals thresholds:**
  - Slow frame: > 16 ms on Android or > 16.67 ms on iOS, adjusted for 120 Hz.
  - Frozen frame: > 700 ms.
  - Cold start: good < 3 s, poor > 5 s. Warm start: good < 1 s, poor > 2 s ([mobile vitals](https://docs.sentry.io/product/dashboards/sentry-dashboards/mobile/mobile-vitals/)).

### 2.6 Envelope, sessions, grouping

- **[V] Envelope:**
  - Newline-delimited. A single-line JSON header (`dsn`, `sdk`, `sent_at`), then items, each with a header (`type`, `length`) and a payload.
  - Endpoint `POST /api/<project_id>/envelope/`. The envelope itself has no compression; ingestion supports HTTP content encoding.
  - Limits: 200 MiB envelope, 1 MiB per event/span/log, 10 MiB compressed replay, 100 sessions per envelope ([develop: envelopes](https://develop.sentry.dev/sdk/data-model/envelopes/)).
- **[V] Item types in Relay:** `event, transaction, attachment, session, sessions, client_report, profile, profile_chunk, replay_event, replay_recording, replay_video, check_in, log, trace_metric, span, feedback`, among others ([item_type.rs](https://github.com/getsentry/relay/blob/3521af1f4fcd49200584fe53444d910eb70c2e9d/relay-server/src/envelope/item/item_type.rs)).
- **[V] Sessions:**
  - Fields `sid`, `did` (hashed server-side), `init`, `started`, `status ∈ {ok, exited, crashed, abnormal, unhandled}`, `errors`, and `attrs.release` (required).
  - After the first send, only `status`, `duration`, and `errors` may change. Sessions can be updated for 5 days.
  - A crash session update must travel in the same envelope as the crash event ([develop: sessions](https://develop.sentry.dev/sdk/telemetry/sessions/)).
- **[V] Release health definitions:**
  - Crash-free sessions are sessions "not ended by a crash". Crash-free users are distinct users with no crash.
  - Abnormal means the SDK can't determine the end state.
  - Mobile sessions restart only after more than 30 s in the background.
  - "Adopted" means the release had ≥ 10% of sessions in the last 6 h ([release health](https://docs.sentry.io/product/releases/health/)).
- **[V] Grouping:**
  - Order of precedence: fingerprint, then stack trace (in-app frames; module, normalized filename, context line; no line numbers), then exception type/value, then message.
  - Configurable with fingerprint rules and stack-trace rules.
  - An AI/embedding similarity step merges *new* hashes into existing issues. It never splits existing groups ([event grouping](https://docs.sentry.io/concepts/data-management/event-grouping/)).
  - Source: [grouping/strategies/newstyle.py](https://github.com/getsentry/sentry/blob/a358f8d8b691f79910569fd19ef745195535d909/src/sentry/grouping/strategies/newstyle.py) (frames contribute only when in-app; recursion collapsed; "ignored because it contains no in-app frames").

### 2.7 Sentry ingestion architecture

- **[V] Flow:**
  - Load balancer → Relay at `/api/0/envelope/` → Ingest Kafka.
  - Ingest consumer → `preprocess-event` → `symbolicate-event` (calls Symbolicator) → `process-event` → `save-event`.
  - `save-event` publishes to the Snuba eventstream (Kafka). Snuba consumers write to ClickHouse. A `postprocess-event` consumer runs alerting.
  - Postgres, Redis, and Memcached support sentry-web and the workers. Relay caches project configs in Redis ([develop: architecture overview](https://develop.sentry.dev/application-architecture/overview/)).
- **[V] Kafka topics (Relay defaults):** `ingest-events`, `ingest-attachments`, `ingest-transactions`, `outcomes`, `outcomes-billing`, `ingest-metrics` ("metrics extracted from sessions, aka release health"), `profiles`, `ingest-replay-recordings`, `ingest-monitors`, `ingest-spans`, `ingest-feedback-events`, `snuba-items` ([relay-kafka config.rs L131–142](https://github.com/getsentry/relay/blob/3521af1f4fcd49200584fe53444d910eb70c2e9d/relay-kafka/src/config.rs)).
- **[V] Self-hosted minimum:** 4 cores, 16 GB RAM + 16 GB swap (32 GB recommended), 20 GB disk. ClickHouse ≥ 26.6 needs x86-64-v3 CPUs. Bundled services: Kafka, ClickHouse, Postgres, Redis, Snuba, Relay, Symbolicator, SeaweedFS, and others ([self-hosted](https://develop.sentry.dev/self-hosted/)).
- **[V] Symbolicator** symbolicates native stack traces and minidumps against symbol servers ([README](https://github.com/getsentry/symbolicator/blob/786db6219bdefbea95f32cd6f1d6005d85499feb/README.md)). It also has JS (source map) and ProGuard crates ([crates](https://github.com/getsentry/symbolicator/tree/786db6219bdefbea95f32cd6f1d6005d85499feb/crates)).

**[A] Takeaway:** Sentry's pipeline is a mature but heavy many-service system. For a v1 we should copy the *shape* (edge validator, then durable log, then stateless processors, then a columnar store) and not the service count.

---

## 3. Competitor matrix (B14)

Prices are list prices on public pages on 2026-12-22. "OSS" refers to SDK licenses checked via LICENSE files or the GitHub API.

| Vendor | Mobile scope | Replay | OTel relationship | SDK license | Backend | Pricing basis (verified) |
|---|---|---|---|---|---|---|
| **Sentry** | Errors, crashes, ANR/hangs, tracing, profiling, replay, logs, release health, feedback | Screenshot + on-device mask, video segments [V] §2.4 | Own envelope protocol. Some OTLP ingest [A] (not verified this session) | MIT [V] | FSL (self-host allowed, no competing SaaS) [V] | Team $29/mo ($26 annual), Business $89/mo. Included: 50k errors, 50 replays, 5M spans, 5 GB logs. Tiered per-unit beyond that, e.g. errors >500k–10M $0.000150 reserved; replays >100k–900k $0.002565 [V] ([pricing](https://sentry.io/pricing/), [pricing docs](https://docs.sentry.io/pricing/)) |
| **Firebase Crashlytics + Performance** | Crashes, non-fatals, ANRs (Android), NDK; perf auto traces `_app_start`, `_app_in_foreground`, `_app_in_background` | None | None (BigQuery export) | Apache-2.0 (firebase-android-sdk) [V] | Proprietary | No-cost on Spark and Blaze [V] ([pricing](https://firebase.google.com/pricing), [Crashlytics](https://firebase.google.com/docs/crashlytics), [ANR](https://firebase.google.com/docs/crashlytics/android/get-started), [perf auto](https://firebase.google.com/docs/perf-mon/automatic)) |
| **Datadog RUM (mobile)** | RUM, errors, crashes, network, replay, profiling; Android, iOS, KMP, RN, Flutter | **Wireframes** (rectangles), not screenshots [V] ([docs](https://docs.datadoghq.com/real_user_monitoring/session_replay/mobile/)) | Accepts OTel on backend [A] | Apache-2.0 (dd-sdk-android, dd-sdk-ios) [V] | Proprietary | RUM Measure $0.15 / 1k sessions (annual), Investigate $3 / 1k, Session Replay $2.50 / 1k, Error Tracking $25 flat for the first 50k then tiered. Error Tracking is included for RUM events [V] ([pricing list](https://www.datadoghq.com/pricing/list/)) |
| **Embrace** | Mobile RUM, crashes, ANRs, network, user timelines, Web RUM | User timeline (not pixel replay) [A] | **Built on OpenTelemetry** [V] ([embrace-android-sdk](https://github.com/embrace-io/embrace-android-sdk)). Embrace engineers maintain opentelemetry-android [V] | Apache-2.0 (Android, Apple, RN SDKs) [V] | Proprietary | Free up to 1M sessions/yr. Pro reported at $80 per 100k sessions [A] (from search snippet of [embrace.io/pricing](https://embrace.io/pricing); the page itself did not render for us) |
| **BugSnag (SmartBear)** | Errors, crashes, stability score, performance spans | None [A] | — | MIT (bugsnag-android LICENSE) [V] | Proprietary | Free: 7.5k events, 1M spans, 7-day retention. Select/Preferred "starting at", 60-day retention. Enterprise custom [V] ([pricing](https://www.bugsnag.com/pricing/)). The "Insight Hub" brand is not on the current page [V] |
| **PostHog** | Analytics, replay, error tracking, logs, flags | **Screenshot** with on-device masking. Wireframe mode deprecated [V] ([mobile replay](https://posthog.com/docs/session-replay/mobile)) | — | MIT (posthog-android). Main repo MIT outside `ee/` [V] ([LICENSE](https://raw.githubusercontent.com/PostHog/posthog/master/LICENSE)) | Self-hostable. ClickHouse-based [V] §7 | 1M events, 5k web recordings, 2.5k mobile recordings, 100k exceptions, 10 GB logs free per month. Mobile recordings $0.01 → $0.003, exceptions $0.00037 → $0.000115 [V] ([pricing](https://posthog.com/pricing)) |
| **Luciq (formerly Instabug)** | Bug reporting, crash, APM, replay | [A] | — | — | Proprietary | Rebranded 24 Sep 2025 [V] ([BusinessWire](https://www.businesswire.com/news/home/20250924435921/en/Instabug-Becomes-Luciq.ai-Pioneers-New-Category)). Priced per DAU + seats; "Not logs, sessions, or traces" [V] ([pricing](https://www.luciq.ai/pricing)) |
| **bitdrift Capture** | On-device ring buffer with remotely controlled "workflows"; crashes; replay on Enterprise | Enterprise [V] | — | **PolyForm Shield 1.0.0** (source-available, not OSI) [V] ([LICENSE](https://github.com/bitdriftlabs/capture-sdk)) | Proprietary | Free: 100k crash reports/mo, 50k MAA, 14-day retention. Enterprise: contact sales. Priced per monthly active app, "No overages" [V] ([pricing](https://bitdrift.io/pricing)) |
| **Grafana Faro (mobile)** | RN SDK (errors, native crashes off by default, tracing); Flutter SDK; OTel Swift exporter | — | OTel-aligned [A] | Apache-2.0 (faro-react-native-sdk) [V] | Grafana Cloud | RN SDK in **Private Preview** [V] ([docs](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/frontend-observability/mobile/react-native/)) |
| **OpenTelemetry (DIY)** | opentelemetry-android (alpha 1.9.0: crash, ANR, slow/frozen frames, startup, sessions, disk buffering); opentelemetry-swift (traces, metrics, logs stable; URLSession, MetricKit instrumentations) | — | Native | Apache-2.0 [V] | Any OTLP backend | Free [V] ([otel-android](https://github.com/open-telemetry/opentelemetry-android), [otel-swift](https://github.com/open-telemetry/opentelemetry-swift)) |

**[P] Gaps a universal OTA + observability platform can fill:**
1. No competitor ties release health to OTA update identity *and* can act on it (pause or roll back an OTA) inside the same product.
2. No vendor covers Lynx (we found no first-party Lynx SDK from the vendors above [A]; not exhaustively searched).
3. Replay pricing is per session everywhere, so on-device triggered capture (bitdrift-style) combined with OTA cohorts is under-served.

---

## 4. Standards

### 4.1 OpenTelemetry status (mobile and client)

- **[V] OTLP** traces, metrics, and logs are Stable; profiles are Development. gRPC uses port 4317. HTTP uses 4318 with `/v1/traces|metrics|logs`. gzip is mandatory server-side. Partial success must not be retried. 429 and 503 are retryable, and `Retry-After` should be honored ([OTLP](https://opentelemetry.io/docs/specs/otlp/)).
- **[V] Semantic conventions** are at 1.46.0. "Mobile" covers mobile *events in logs* only, status **Development** ([mobile](https://opentelemetry.io/docs/specs/semconv/mobile/)). "App" conventions are Development and "have moved to the OpenTelemetry Client-Side semantic conventions repository" ([app](https://opentelemetry.io/docs/specs/semconv/app/)).
- **[V] `open-telemetry/semantic-conventions-client-side`** is "still in the process of bootstrapping". Only `client-side-dev` is published, "as nothing here is stable yet". Coordination happens in the Client Instrumentation SIG and #otel-client-side-telemetry ([repo](https://github.com/open-telemetry/semantic-conventions-client-side)). `enduser.id` and `enduser.pseudo.id` were deprecated in favour of that repo ([semconv CHANGELOG v1.45.0](https://raw.githubusercontent.com/open-telemetry/semantic-conventions/v1.45.0/CHANGELOG.md)).
- **[V] opentelemetry-android:** 1.9.0-alpha. Bundled instrumentation: activity and fragment lifecycle, ANR, crash, network change, slow/frozen frames, startup, sessions, orientation. Disk buffering (example: 5 MB cache, 30 s export). Maintainers from Elastic, Embrace, and Splunk ([repo](https://github.com/open-telemetry/opentelemetry-android)).
- **[V] opentelemetry-swift:** traces, metrics, and logs are "considered stable". Instrumentation: URLSession, NetworkStatus, ResourceExtension, MetricKit ([repo](https://github.com/open-telemetry/opentelemetry-swift)).

### 4.2 W3C Trace Context

**[V]** W3C Recommendation, 23 Nov 2021. `traceparent = version-traceid(32 hex)-parentid(16 hex)-flags`, 55 characters for v00. `tracestate` allows at most 32 members and should be propagated up to at least 512 characters ([W3C](https://www.w3.org/TR/trace-context/)).

### 4.3 Android vitals (platform definitions)

- **[V] ANR triggers:** input dispatch not handled within 5 s; `startForeground` not called within 5 s; broadcast timeout (10 s with a foreground activity); service and job timeouts ([ANR](https://developer.android.com/topic/performance/vitals/anr)).
- **[V] Slow frames:** 16–700 ms. **Frozen frames:** 700 ms–5 s. **ANR:** > 5 s ([render/frozen](https://developer.android.com/topic/performance/vitals/frozen)).
- **[V] Core vitals bad-behaviour thresholds:** user-perceived crash rate 1.09% overall / 8% per phone model; user-perceived ANR rate 0.47% / 8%. Rates are computed per daily active user over 28 days. Android vitals sees crashes "before SDK initialization" that SDKs miss. Memory thresholds affect store visibility from 15 Feb 2027 ([vitals](https://developer.android.com/topic/performance/vitals)).
- **[V] Startup:** cold, warm, and hot defined. TTID is reported by the framework; TTFD via `reportFullyDrawn` and `FullyDrawnReporter` ([launch-time](https://developer.android.com/topic/performance/vitals/launch-time)).

### 4.4 Apple

- **[V] Hangs:** "Most of Apple's developer tools start reporting issues when the period of unresponsiveness for the main run loop exceeds 250 ms." Hang reporting measures only the main run loop ([Understanding hangs](https://developer.apple.com/documentation/xcode/understanding-hangs-in-your-app)).
- **[V] MetricKit:** "delivers metric reports about the previous 24 hours to your app at most once per day". Diagnostic reports (crashes, hangs, energy, disk writes) "arrive immediately in iOS 15 and later" ([MetricKit](https://developer.apple.com/documentation/metrickit)).
- **[A]** Xcode Organizer shows aggregated hang, launch, and memory metrics from users who opted in to share analytics. Not re-verified this session.

### 4.5 Decision: OTel vs proprietary vs hybrid

| Option | Pros | Cons / risks |
|---|---|---|
| **A. Pure OTel (OTLP everywhere, OTel SDKs on device)** | Standard. Customers can dual-export. Backend correlation with Node, Java, and Kotlin servers is trivial. The vendor-neutral story sells to enterprises. | Mobile semconv not stable [V]. opentelemetry-android is alpha [V]. No standard for replay, minidumps, symbol upload, or session aggregates. OTel Java SDK size and startup cost on Android [A]. |
| **B. Proprietary (Sentry-like envelope)** | Full control. Compact. Crash and replay first. | Lock-in perception. We re-solve propagation and semantics. No ecosystem. |
| **C. Hybrid (recommended) [P]** | OTLP/HTTP for spans, logs, and metrics, using OTel attribute names where they exist and a namespaced `ota.*` / `app.*` extension. Custom endpoints for crashes, attachments, replay, and sessions. W3C trace context. SDKs export OTLP so customers can tee to their own collector. | Two protocol surfaces to maintain. We must track client-side semconv churn. |

**[P] Why C wins:** it keeps backend-trace correlation and enterprise "bring your own collector" (OTLP is stable) without blocking on immature mobile semconv, or forcing replay and minidumps into a protocol that has no model for them.

---

## 5. Framework capability matrix (B14)

Key: **Auto** means available without code beyond init and a build plugin. **Manual** means an API call or instrumentation is needed. **—** means not available or not found. Each cell cites its basis. Where we state *our* plan, it is [P].

| Capability | Native Android | Native iOS | React Native | Expo | Flutter | Capacitor | Lynx |
|---|---|---|---|---|---|---|---|
| Crash capture | Auto: JVM uncaught + NDK signals; ANR via watchdog or AppExitInfo [V] §2.3 | Auto: Mach/signal/NSException (Sentry, Crashlytics) [A]; hangs [V] | Auto: JS global handler + native SDK crashes [V] (native layer in RN SDK) | Same as RN, plus Expo Updates context and emergency-launch event [V] | Auto: Dart errors + native (sentry-dart MIT [V]) [A] details | Auto: JS + native iOS (dSYM) [V] ([docs](https://docs.sentry.io/platforms/javascript/guides/capacitor/)); Android native [A] | Hooks only: `LynxViewClient.onReceivedError(LynxError)`, `onReceivedJSError`, `onReceivedNativeError`, `onReceivedJavaError` [V] ([LynxViewClient.java](https://github.com/lynx-family/lynx/blob/1edcfc971b1385fcb066e95ac346f8d7029f40c5/platform/android/lynx_android/src/main/java/com/lynx/tasm/LynxViewClient.java)). Host app crash = native SDK [P] |
| Symbolication | R8/ProGuard mapping; NDK debug symbols [V] (Symbolicator proguard/native crates) | dSYM [V] | Source maps + Debug IDs (Hermes needs extra step) [V] | `expo-upload-sourcemaps` for EAS Update; auto upload on EAS Build [V] | Dart obfuscation symbols [A] | Source maps [V] | JS bundle source maps [A] (Lynx bundle format must be checked) |
| Startup / TTID / TTFD | Auto TTID; TTFD manual (`reportFullyDrawn` or Sentry API) [V] | Auto app start [A]; TTFD manual [A] | TTID auto with React Navigation integration; TTFD manual [V] | Same as RN [V] | Auto frames and app start [A] | Web vitals in WebView [A] | `onFirstScreen()`, `onFirstLoadPerfReady(LynxPerfMetric)`, `onUpdatePerfReady`, `onTimingSetup/Update` [V] (same file); JS `performance` typings [V] ([performance.d.ts](https://github.com/lynx-family/lynx/blob/1edcfc971b1385fcb066e95ac346f8d7029f40c5/js_libraries/types/types/background-thread/performance.d.ts)) |
| Slow/frozen frames | Auto, API 24+ [V] | Auto [V] (Sentry vitals) | Auto via native [V] | Auto via native [A] | Auto [V] (frame delay listed for Flutter) | — [A] | Native host frames only [A]; Lynx `onFlushFinish(FlushInfo)` [V] |
| Network spans | OkHttp interceptor (manual add) [V] | URLSession auto [A]; OTel URLSession instrumentation [V] | fetch/XHR auto [A] | Same [A] | Dio/http wrappers, manual [A] | fetch/XHR auto [A] | JSB timing `onCallJSBFinished` [V]; HTTP via host [P] |
| Session replay | Screenshot + mask (Sentry, PostHog); wireframes (Datadog) [V] | Same [V] | Native capture, RN mask components [V] | Same as RN; not in Expo Go [A] | iOS + Android [V]; web experimental [V] | Web replay in WebView [A] | **None exists [A].** Native screenshot capture would see Lynx-rendered native views; masking needs Lynx element → native view mapping [P] |
| Tracing (W3C) | Auto `http.client` spans + header injection [A] | Same [A] | Same [A] | Same [A] | Manual/auto per client [A] | Auto (browser tracing) [V] | Manual [P] |
| Logs / breadcrumbs | Timber/Logcat integrations [V] (sentry-android-timber module) | OSLog [A] | console capture [A]; Expo Updates breadcrumbs [V] | Same [V] | Manual [A] | console [A] | `onReceivedError` + JSB events as breadcrumbs [P] |

**[P] Build order:** RN/Expo (largest OTA overlap), then native Android and native iOS (required underneath RN anyway), then Flutter, then Capacitor, then Lynx (hooks exist; nobody ships an SDK).

---

## 6. SDK architecture (B11, B14)

### 6.1 Layering

```mermaid
flowchart TB
  subgraph JSLayer["JS / Dart / Lynx-JS facade (thin)"]
    A1[API: captureException, trackScreen, startSpan...]
    A2[JS error handlers, navigation integrations, fetch/XHR]
  end
  subgraph Native["Native core (Kotlin / Swift), one per OS"]
    N1[Scope & context store: user, tags, release identity]
    N2[Crash handlers: signals, Mach, JVM, NDK, AppExitInfo, MetricKit]
    N3[Watchdogs: ANR/app-hang, JS-thread hang]
    N4[Perf: app start, TTID/TTFD, frames, HTTP]
    N5[Replay: capture → mask → encode]
    N6[Session tracker: start/end/30s bg rule]
    N7[Envelope/OTLP serializer + gzip]
    N8[Persistent disk queue, rate-limit & retry, client reports]
  end
  A1 --> N1
  A2 --> N1
  N2 & N3 & N4 & N5 & N6 --> N7 --> N8 -->|HTTPS| Edge[(Ingest edge)]
```

**[P] Rules:**
- The native core owns persistence and crash capture. JS can be dead when a crash happens; Sentry's JS-hang watchdog follows the same reasoning [V] §2.2.
- Facades are thin and generated from one IDL. For RN, a TurboModule or Nitro binding; we choose per OTA-side findings.
- Release identity is read *natively at process start*, from the OTA adapter's persisted state, before JS loads. That way native crashes in the first second are attributed to the right OTA update. Sentry's warning about late CodePush metadata shows why [V] §2.2.

### 6.2 Unified API sketches (design only) [P]

**TypeScript (RN / Expo / Capacitor / Lynx-JS facade)**

```ts
export interface ReleaseIdentity {
  appId: string;                 // reverse-DNS bundle/package id
  platform: 'ios' | 'android';
  nativeVersion: string;         // CFBundleShortVersionString / versionName
  nativeBuild: string;           // CFBundleVersion / versionCode
  runtimeVersion?: string;       // OTA compatibility key (Expo runtimeVersion or our fingerprint)
  ota?: {
    updateId: string;            // UUID of installed OTA update (absent = embedded bundle)
    channel: string;
    rolloutCohort?: number;      // 0..9999 sticky bucket used by OTA targeting
    isEmbeddedLaunch: boolean;
    isEmergencyLaunch?: boolean; // launched fallback after failed update
  };
  environment: 'development' | 'staging' | 'production' | string;
  bundleDebugIds?: string[];     // source-map Debug IDs of loaded bundles
}

export interface InitOptions {
  dsn: string;                         // public ingest key + endpoint
  sampleRates?: { errors?: number; traces?: number; replaySession?: number; replayOnError?: number; logs?: number };
  privacy?: { maskAllText?: boolean; maskAllImages?: boolean; sendDefaultPii?: boolean; consent?: ConsentState };
  otlp?: { tee?: { endpoint: string; headers?: Record<string, string> } }; // customer's own collector
  beforeSend?: (e: TelemetryEvent) => TelemetryEvent | null;
  offline?: { maxDiskBytes?: number; maxAgeHours?: number };
}

export type ConsentState = { analytics: boolean; diagnostics: boolean; replay: boolean };

export interface Observability {
  initialize(opts: InitOptions): Promise<void>;
  captureException(err: unknown, ctx?: EventContext): string;      // returns eventId
  captureMessage(msg: string, level?: Level, ctx?: EventContext): string;
  captureEvent(e: TelemetryEvent): string;
  identifyUser(u: { id?: string; anonymousId?: string; traits?: Record<string, unknown> } | null): void;
  addBreadcrumb(b: Breadcrumb): void;
  setTag(k: string, v: string): void;
  setContext(name: string, ctx: Record<string, unknown> | null): void;
  startTransaction(name: string, op: string): Span;   // root span (alias of startSpan with no parent)
  startSpan<T>(opts: { name: string; op?: string; attributes?: Attrs }, fn: (s: Span) => T): T;
  trackScreen(name: string, attrs?: Attrs): void;      // navigation + TTID anchor
  reportFullyDisplayed(screen?: string): void;         // TTFD
  trackEvent(name: string, props?: Attrs): void;       // product analytics (separate module/consent)
  startSessionReplay(mode?: 'session' | 'buffer'): void;
  stopSessionReplay(): void;
  setConsent(c: Partial<ConsentState>): void;
  getReleaseIdentity(): ReleaseIdentity;
  flush(timeoutMs?: number): Promise<boolean>;
}
```

**Kotlin (Android core)**

```kotlin
interface Observability {
    fun initialize(context: Context, options: ObsOptions)
    fun captureException(t: Throwable, ctx: EventContext? = null): EventId
    fun captureMessage(msg: String, level: Level = Level.INFO): EventId
    fun identifyUser(user: User?)
    fun addBreadcrumb(b: Breadcrumb)
    fun setTag(key: String, value: String)
    fun setContext(name: String, value: Map<String, Any?>?)
    fun <T> startSpan(name: String, op: String? = null, block: (Span) -> T): T
    fun trackScreen(name: String, attrs: Map<String, Any?> = emptyMap())
    fun reportFullyDisplayed()
    fun startSessionReplay(mode: ReplayMode = ReplayMode.SESSION)
    fun setConsent(consent: Consent)
    fun flush(timeoutMs: Long = 2_000): Boolean
}

/** Implemented by each OTA adapter (Module A) so telemetry knows the installed update before JS starts. */
fun interface ReleaseIdentityProvider { fun current(): ReleaseIdentity }
```

**Swift (iOS core)**

```swift
public protocol Observability {
    func initialize(options: ObsOptions) throws
    @discardableResult func captureException(_ error: Error, context: EventContext?) -> EventID
    @discardableResult func captureMessage(_ message: String, level: Level) -> EventID
    func identifyUser(_ user: User?)
    func addBreadcrumb(_ crumb: Breadcrumb)
    func setTag(_ key: String, _ value: String)
    func setContext(_ name: String, _ value: [String: Any]?)
    func startSpan<T>(name: String, op: String?, _ body: (Span) throws -> T) rethrows -> T
    func trackScreen(_ name: String, attributes: [String: AttributeValue])
    func reportFullyDisplayed()
    func startSessionReplay(mode: ReplayMode)
    func setConsent(_ consent: Consent)
    func flush(timeout: TimeInterval) -> Bool
}

public protocol ReleaseIdentityProvider { func current() -> ReleaseIdentity }
```

### 6.3 Shared vs native [P]

| Shared (spec + codegen) | Native per OS |
|---|---|
| Data model (event, span, session, replay segment), attribute names, sampling algorithm (deterministic hash of trace or session id), consent state machine, scrubbing rule format, envelope/OTLP mapping | Crash handlers, watchdogs, frame metrics, screenshot capture and masking, video encoding, disk queue, background upload (WorkManager / BGTaskScheduler) |

### 6.4 Overhead, battery, offline [A]/[V]

- **[V] Reference point:** Sentry replay overhead is +10 MB, +6 percentage points CPU, 7 KB/s (§2.4). OTel Android disk buffering example: 5 MB cache, 30 s export interval [V] §4.1.
- **[P] Budgets:**
  - Init < 5 ms on the main thread, with everything else deferred.
  - Idle memory < 5 MB without replay.
  - Disk queue capped at 10 MB, 72 h TTL, oldest-first eviction. Crashes have priority over spans.
  - Uploads batched every 30 s or on background. Only on unmetered network for replay unless on-error.
  - Gzip on everything. Honor 429 with `Retry-After` (OTLP rule [V] §4.1).
  - Client reports count dropped items so server-side rates stay correct. Sentry's `sendClientReports` defaults to true [V] ([Options.swift](https://github.com/getsentry/sentry-cocoa/blob/78c8409d724cb0050bffd68769cda5576b4af52e/Sources/Swift/Options.swift)).

---

## 7. Ingestion architecture (B12, B14)

### 7.1 Reference: PostHog

**[V]** Capture service (Rust): decompresses, normalizes, writes to Kafka `events_plugin_ingestion` (plus overflow and historical topics). A hot `distinct_id` at about 5k events/min goes to overflow, and person processing is skipped. A Node.js ingestion worker runs transformations, person processing in Postgres, and event processing, then writes to Kafka `clickhouse_events_json`, which feeds the ClickHouse events table ([how PostHog works](https://posthog.com/docs/how-posthog-works/ingestion-pipeline)).

### 7.2 Proposed pipeline [P]

```mermaid
flowchart LR
  SDK[Mobile SDKs<br/>OTLP + /crash + /replay + /sessions] -->|HTTPS gzip| LB[Edge LB / WAF]
  LB --> EDGE["Ingest edge (Rust or Go, stateless)<br/>auth key → project, quotas (Redis),<br/>schema validate, size limits,<br/>PII scrub v1, sampling, client reports"]
  EDGE -->|MVP: direct| PGQ[(Postgres outbox / SQS)]
  EDGE -->|Scale ≥100M/mo| K[(Kafka / Redpanda<br/>topics: errors, spans, logs,<br/>sessions, replay-meta, outcomes)]
  EDGE -->|blobs| S3[(S3: raw crash payloads,<br/>minidumps, replay segments)]
  K --> PROC[Event processor<br/>normalize, enrich release identity]
  PGQ --> PROC
  PROC --> SYM[Symbolication workers<br/>source maps, R8 mapping, dSYM/ELF]
  SYM --> GRP[Grouping + issue upsert<br/>fingerprint, dedup, regressions]
  GRP --> PG[(Postgres: issues, assignments,<br/>releases, alert rules)]
  GRP --> CH[(ClickHouse: events, spans,<br/>logs, sessions, replay index)]
  PROC --> CH
  CH --> AGG[Release-health & rollout evaluator<br/>every 5 min]
  AGG --> ALERT[Alerting / notifications]
  AGG -->|pause / rollback request| OTA[OTA control plane<br/>Module A]
  DBG[Debug-file upload API<br/>CLI / CI] --> S3
```

**[P] Edge responsibilities:**
- Reject before the queue: bad key, quota exhausted, oversize payload. Answer fast with 200, 429, or 413.
- Record **outcomes** (accepted, filtered, rate-limited, invalid), as Relay does with the `outcomes` and `outcomes-billing` topics [V] §2.7.
- Run a first-pass scrubber so raw PII never lands in Kafka or S3. See §16.

### 7.3 Store evaluation (B12)

| Store | Workload fit | Ops cost / complexity | Verdict [P] |
|---|---|---|---|
| **ClickHouse** | Append-heavy, wide events; aggregations by release, device, OS; p50–p99 via quantiles; high compression. Used by both Sentry (via Snuba) and PostHog [V] §2.7, §7.1 | Cloud: Basic $0.21811 and Scale $0.29846 per compute-unit-hour (8 GiB / 2 vCPU); storage $25.30/TB-month [V] ([pricing](https://clickhouse.com/pricing)). Self-run needs Keeper, replication, and upgrade expertise [A] | **Primary analytics store.** Start on ClickHouse Cloud. |
| **PostgreSQL** | Transactional metadata: orgs, issues, assignment, alert rules, release registry, OTA linkage | Low. Managed RDS/Aurora [A] (not priced here) | **System of record for metadata.** Possibly also events in the MVP below about 10M/month, but that means a migration later. Prefer ClickHouse from day one. |
| **Kafka (MSK) / Redpanda** | Durable buffer, replay of processing, fan-out | MSK m7g.large $0.204/broker-hour; storage $0.10/GB-month; Serverless $0.75/cluster-hour + $0.0015/partition-hour + $0.10/GB in [V] ([MSK pricing](https://aws.amazon.com/msk/pricing/)). Redpanda pricing not verified [A] | **Add at ~100M events/month** or when processing must be replayable. Before that, use SQS or a Postgres outbox. |
| **Redis** | Quotas, rate limits, dedup windows, project-config cache (Relay uses Redis this way [V] §2.7) | Low | Yes. |
| **S3** | Replay video segments, raw crash JSON, minidumps, debug files | Standard $0.023/GB-month (first 50 TB), $0.022 next 450 TB; IA $0.0125; Glacier IR $0.004; PUT $0.005 per 1k; GET $0.004 per 10k [V] (AWS Price List API, us-east-1, publication 2026-12-14: `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonS3/current/us-east-1/index.json`) | **Yes for all blobs.** Lifecycle to IA or Glacier IR after 30 days. |
| **OpenSearch** | Full-text log search | Another cluster to run. ClickHouse has token/ngram skip indexes [A] | **Not in v1.** Revisit for enterprise log search. |

---

## 8. Storage architecture [P]

| Data | Store | Key / partitioning | Retention default |
|---|---|---|---|
| Error events (normalized) | ClickHouse `events` (ReplacingMergeTree on event_id) | `PARTITION BY toYYYYMMDD(ts)`, `ORDER BY (project_id, issue_id, ts)` | 90 d (Business), 30 d (Free) |
| Raw error payload (stack, breadcrumbs, contexts) | S3 `tenant/project/yyyy/mm/dd/event_id.json.gz` | — | Same as events |
| Spans | ClickHouse `spans` | `ORDER BY (project_id, trace_id, start_ts)` + skip index on `release_key`, `name` | 30 d |
| Logs | ClickHouse `logs` | `ORDER BY (project_id, ts)` + token bloom on body | 14–30 d |
| Sessions | ClickHouse `sessions_raw` + `AggregatingMergeTree` hourly rollup by `release_key` | — | Raw 30 d, rollup 13 months |
| Replay index | ClickHouse `replays` (one row per segment: replay_id, ts range, urls/screens, error ids, release_key) | — | 30 d |
| Replay media | S3 (segments compacted into one object per replay after close) | — | 30 d, then delete |
| Issues, assignment, alert rules, releases, OTA linkage | Postgres | — | Lifetime of project |
| Debug files (dSYM, mapping.txt, source maps) | S3, content-addressed by debug ID / UUID | — | Until the release is deleted |

`release_key` **[P]** is a 64-bit hash of `(app_id, platform, native_build, ota_update_id or 'embedded', channel)`. The full identity row lives in Postgres and is mirrored to a ClickHouse dictionary.

---

## 9. Tracing (B4) [P]

- IDs: W3C `traceparent` [V] §4.2. The SDK injects it on outgoing HTTP to allow-listed hosts only (`tracePropagationTargets`), so trace headers don't leak to third parties.
- Backend correlation: Node/NestJS, Java, and Kotlin services running OTel SDKs continue the trace and export OTLP to us or to their own vendor. Our OTLP endpoint accepts backend spans, so waterfalls join on `trace_id`.
- Sampling:
  - Head-based in the SDK: a deterministic hash of the trace id against `traces` rate.
  - Errors are always kept.
  - Tail-ish "keep traces that contain an error or slow span" at the processor, for traces whose spans all arrive within a 60 s window [A].
- Mobile root spans: `app.start.cold|warm`, `ui.load` (screen), `ui.load.initial-display`, `ui.load.full-display`, and `http.client`. These names follow Sentry's convention [V] §2.5. We would map them to OTel names when client-side semconv stabilizes [P].

---

## 10. Session replay (B3, B14)

### 10.1 Capture choice [P]

| Approach | Who | Pros | Cons |
|---|---|---|---|
| Screenshot + on-device mask → video (H.264) | Sentry [V], PostHog [V] | Pixel-faithful. Works for any renderer, including Lynx and Flutter native views | Masking is best-effort. Custom-drawn views and maps leak unless masked [V]. Higher bandwidth (~7 KB/s [V]). |
| Wireframe (rectangles from the view tree) | Datadog [V] | Small payloads. Privacy by construction (no pixels for text unless allowed) | Low fidelity. Each renderer needs its own mapper (Compose, SwiftUI, RN, Lynx). |

**[P] Recommendation:** screenshot capture with *masking on by default* (text, images, inputs, WebViews) for v1, matching the market's working approach. Add a wireframe mode later for regulated tenants.

### 10.2 Replay pipeline [P]

```mermaid
sequenceDiagram
  participant App as App (native core)
  participant Disk as On-device ring buffer
  participant Edge as Ingest edge
  participant S3 as S3 (segments)
  participant Proc as Replay processor
  participant CH as ClickHouse replays index
  App->>App: capture frame (1 fps) → mask regions from view tree
  App->>Disk: append frame + taps/nav/network breadcrumbs
  alt mode = session (sampled)
    App->>Edge: every 5 s: replay_meta + segment N (video, gzip events)
  else mode = buffer (on-error)
    App->>Disk: keep last 30–60 s
    App->>Edge: on error/crash: flush buffer + continue as session
  end
  Edge->>Edge: auth, quota, size check, consent flag check
  Edge->>S3: PUT tmp/replay_id/segment_N
  Edge->>Proc: enqueue segment metadata
  Proc->>CH: upsert replay row (screens, error_ids, trace_ids, release_key)
  Proc->>S3: on session close: concatenate → replay_id.mp4 + events.json.gz; delete tmp
  Note over Proc,CH: Error events carry replay_id; replay rows carry error_ids (two-way link)
```

**[P] Privacy guards:**
- Server-side reject if the tenant's consent flag `replay=false` arrives with a segment.
- Per-tenant kill switch.
- Never record when the OS reports secure/screen-capture-protected windows (Android `FLAG_SECURE`) [A].
- Mask components for RN, Compose, and SwiftUI.
- WebViews masked in full by default. PostHog does the same when masking is on [V].

### 10.3 Per-framework replay [P]

- **Native iOS / Android:** core implementation.
- **RN / Expo:** native capture plus `<Mask>` / `<Unmask>` components mapped to native view tags. Sentry does this with `CustomMask.tsx` [V] ([replay dir](https://github.com/getsentry/sentry-react-native/tree/863b489734972f9119986288466cf6693e30a5ec/packages/core/src/js/replay)). Not available in Expo Go, because there's no custom native code [A].
- **Lynx:** native capture works on the host window. Masking needs Lynx's element-to-native-view mapping. This is a research spike (§19).

---

## 11. Logs and breadcrumbs (B5) [P]

- Structured logs go out as OTLP logs (severity, body, attributes, `trace_id` / `span_id`). That gives log↔trace↔error correlation for free.
- Breadcrumbs are a ring buffer (100 items) attached to errors: navigation, HTTP (method, host, path template, status, duration), lifecycle, connectivity, user taps (accessibility label, not text), console (level ≥ warn by default), and OTA lifecycle. The OTA lifecycle crumbs mirror Sentry's expo-updates breadcrumbs [V] §2.2: check, download, install, rollback, emergency launch.
- Indexing: ClickHouse with a token bloom filter on body, plus a low-cardinality severity column. Retention 14 d by default.

---

## 12. Grouping strategy (B1, B14) [P]

1. **Precedence:** SDK fingerprint, then project fingerprint rules, then the stack-trace hash, then exception type + normalized message, then message. This mirrors Sentry [V] §2.6.
2. **Stack-trace hash inputs:**
   - Only *in-app* frames after symbolication. Inputs per frame are module/package, function (with Kotlin/Swift mangling normalized and lambda/closure indices stripped), and normalized filename. **No line numbers, no addresses.**
   - Collapse recursion. Cap at the top 30 in-app frames.
   - JS: requires source-mapped frames. A minified stack gets a temporary "unsymbolicated" group that is re-hashed when the source map arrives.
3. **Platform specifics:**
   - ANR: group by the main-thread top in-app frames. System-frame-only ANRs are split by foreground/background (Sentry does the same [V] §2.3).
   - Native crash: signal + top in-app frames.
   - RN red-box errors: separate from native crashes even if the same JS error later causes a native abort. Link the two via `linked_event_id`.
4. **Message normalization:** strip numbers, UUIDs, hex, URLs, and emails before hashing. Emails are also PII, see §16.
5. **Grouping versioning:** store `grouping_config_version` on every event. Allow re-grouping only for *new* events, never silent splits. Offer merge and unmerge.
6. **Later:** embedding similarity to *suggest* merges (Sentry auto-merges only new hashes [V]). For us it stays suggest-only until precision is measured.
7. **Issue states:** unresolved, resolved (in release X, or "in next OTA update"), ignored (until N occurrences or users, or a time window), regressed (seen in a release ≥ the resolved release). **"Resolved in OTA update U"** is new [P]: a regression fires if the issue appears on a device whose `ota_update_id` is U or later on the same native build.

---

## 13. Release health and OTA correlation (B6, B14)

### 13.1 Shared release identity [P]

The identity in §6.2 is persisted by the OTA adapter (Module A) and read by the observability core at process start. Every session, event, span, and replay carries `release_key` plus the raw fields. For Sentry-protocol compatibility we also emit `release = appId@nativeVersion+nativeBuild` and `dist = nativeBuild`, the same format Sentry's RN native release uses [V] §2.2.

```mermaid
flowchart TB
  subgraph Device
    OTA[OTA adapter<br/>installed update U, channel C, cohort k] -->|persisted state| RID[ReleaseIdentityProvider]
    RID --> OBS[Observability core]
    OBS -->|sessions, crashes, perf, replays<br/>tagged release_key| ING[(Ingest)]
    OTA -->|lifecycle: check/download/verify/install/activate/fail/rollback| ING
  end
  ING --> CH[(ClickHouse)]
  CH --> RH["Release health per (native_build × update × channel × cohort)<br/>crash-free sessions/users, ANR rate, TTID p75, new issues"]
  CH --> FUN["OTA funnel: eligible → downloaded → installed → activated → healthy"]
  RH --> EVAL{Rollout evaluator<br/>treatment = U, control = previous update on same native build}
  FUN --> EVAL
  EVAL -->|pass| ADV[Advance rollout step]
  EVAL -->|guarded fail| PAUSE[Auto-pause]
  PAUSE -->|adapter.supportsSafeRollback && severe| RB[Auto-rollback directive]
  PAUSE --> HUMAN[Notify + require human for rollback otherwise]
```

### 13.2 Computation [P]

- **Session counting:**
  - Follow Sentry's semantics [V] §2.6: a session starts at foreground, the same session continues if the app returns from the background within 30 s, and statuses are exited, crashed, abnormal, or unhandled.
  - Pre-aggregate on device per minute for high-volume apps. Server-mode aggregates exist in Sentry's spec [V].
- **Crash-free sessions(R)** = 1 − crashed / total, over sessions with `release_key = R`.
- **Crash-free users(R)** = 1 − uniq(did with ≥ 1 crashed session) / uniq(did). Use `uniqExact` per hour rolled up via HLL `uniqCombined` [A] (ClickHouse function availability assumed).
- **Delayed attribution:** Android ≥ 11 ANRs and iOS watchdog terminations are reported on the *next launch* [V] §2.3. The evaluator therefore waits for a **reporting lag window**. **[P]** default 2 h, or until ≥ 50% of exposed devices have relaunched, before it trusts a rollout step.
- **Adoption:** share of sessions on release R over the last 6 h. Sentry uses a 10% threshold for "adopted" [V] §2.6.

### 13.3 Auto-pause / rollback statistics [P]

- **Design:** a *concurrent* control.
  - During a staged OTA rollout, devices in cohorts not yet offered U stay on U₀ (the previous update on the same native build and channel).
  - Comparing U and U₀ over the same wall-clock window removes time-of-day and backend-incident confounding. A before/after comparison would not.
- **Primary metric:** crashed-session proportion. **Guardrails:** ANR rate (Android), fatal-hang rate (iOS), OTA install failure rate, JS-error-per-session rate, TTID p75.
- **Minimum sample size** for a fixed-horizon one-sided two-proportion test:
  - Formula: n per arm ≈ [z₁₋α·√(2p̄(1−p̄)) + z₁₋β·√(p₀(1−p₀)+p₁(1−p₁))]² / (p₁−p₀)²
  - Example: baseline crash rate p₀ = 0.5% of sessions; detect doubling to p₁ = 1.0%; α = 0.01 one-sided (z = 2.326); power 0.8 (z = 0.842); p̄ = 0.0075.
  - √(2·0.0075·0.9925) = 0.12201 → × 2.326 = 0.28380.
  - √(0.005·0.995 + 0.01·0.99) = 0.12196 → × 0.842 = 0.10269.
  - (0.28380 + 0.10269)² = 0.14937. Divided by (0.005)² = 0.000025, that gives **≈ 5,975 sessions per arm**.
  - Detecting a 25% relative increase needs about 16× more (the effect size enters squared) [P].
- **Continuous monitoring:** evaluating every 5 minutes with a fixed-horizon test inflates false positives (the "peeking" problem). Use **always-valid / sequential inference**: an mSPRT or a group-sequential design with an O'Brien-Fleming-type α-spending function. Reference: Johari, Pekelis, Walsh, *Always Valid Inference* [V] ([arXiv:1512.04922](https://arxiv.org/abs/1512.04922)).
- **Display intervals:** Wilson score interval, which "cannot be negative" and behaves well at small n [V] ([NIST handbook 7.2.4.1](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm)).
- **False-positive guards:** all must pass before an *automatic* action.
  1. Minimum exposure: ≥ N_min sessions per arm (from the power calculation; floor 2,000), **≥ 20 crash events in treatment**, ≥ 500 distinct devices per arm.
  2. Per-device cap: a device contributes at most 3 crashed sessions per hour. This stops crash loops on a handful of devices from dominating.
  3. Concentration check: the regression must not come from a single device model or OS version under 5% of exposure. If it does, route to "per-device alert", not rollback.
  4. Attribution check: at least one *new* issue (first seen on U), or a significant increase in an issue whose symbolicated frames are in bundle code changed by U. We know the changed modules from the OTA build diff.
  5. Reporting-lag window elapsed (§13.2).
  6. Multiple metrics: Holm–Bonferroni across primary metric + guardrails.
  7. Two thresholds. **Pause** at sequential p < 0.01 (cheap and reversible). **Rollback** at p < 0.001 *and* `adapter.supportsSafeRollback` (rollback must be a supported OTA operation; see the Part A docs) *and* tenant policy `autoRollback=true`. Otherwise notify and require a human.
  8. Hysteresis: after a pause, never auto-resume. Resume requires a human, or a second evaluation window that passes.
- **Emergency fast path:** if U causes boot loops (expo-updates "emergency launch" events [V] §2.2, or crashes within 5 s of launch on ≥ 1% of devices with ≥ 50 devices), pause immediately with no sequential test. The cost of waiting dominates.

---

## 14. Alerting (B9) [P]

| Alert type | Signal | Default |
|---|---|---|
| New issue | First seen, level ≥ error | Notify on first event for production |
| Regression | Resolved issue seen in a newer release or OTA update | Always |
| Issue frequency | Events or users per window > threshold | User-defined |
| Crash-free drop | Crash-free sessions(R) < threshold, or Δ vs control (sequential test as in §13.3) | 99.5% sessions |
| ANR spike | ANR rate per release > 0.47% (Play bad-behaviour threshold [V] §4.3) | On |
| Slow endpoint | p95 `http.client` duration by host+route template, Δ vs 7-day baseline | Off |
| Memory | OOM / low-memory-kill rate | Off |
| OTA install failure | Failed / attempted > 2% with n ≥ 200 | On |
| Release health gate | Rollout evaluator outcome | On |

- **Pipeline:** evaluator, then dedup key `(rule_id, issue_or_release, window)`, then routing (project → team → channel), then escalation (re-notify after N min if unacknowledged; PagerDuty / Opsgenie), then history in Postgres.
- **Channels:** email, Slack, Teams, Discord, generic webhook (HMAC-signed), PagerDuty, GitHub / Jira issue creation.

---

## 15. Product analytics, feedback, AI (B7, B8, B10) [P]

- **Analytics (B7):**
  - Separate consent bucket (`analytics`). Events land in the same ClickHouse cluster in different tables. PostHog shows that ClickHouse plus Postgres person tables scale for this [V] §7.1.
  - v1: events, screens, identify/alias, DAU/WAU/MAU, retention, funnels.
  - Don't build cohorts, journeys, or a warehouse in v1. Offer an export (S3/Parquet) and a PostHog / Segment-compatible capture shim instead.
- **Feedback (B8):** an in-app widget sends a `feedback` item (Sentry has a `feedback` item type [V] §2.6) with an optional screenshot (masked) and links to `replay_id`, `event_id`, and `release_key`. It is managed as an issue type with assignment.
- **AI (B10, future):**
  - Grounded summaries over a single issue: symbolicated frames, breadcrumbs, release diff, top tags.
  - "What changed in OTA U" by joining issue first-seen with the OTA build's changed modules.
  - Natural-language → SQL over a *curated* ClickHouse view with tenant row filters.
  - Never send unscrubbed payloads to a model. Per-tenant opt-in.

---

## 16. Privacy model (B13, B14)

### 16.1 Legal anchors

**GDPR (Regulation (EU) 2016/679),** official text via EUR-Lex PDF `https://eur-lex.europa.eu/legal-content/EN/TXT/PDF/?uri=CELEX:32016R0679` (88 pages; text extracted this session):
- **[V]** Art. 5(1)(e): data must be "kept in a form which permits identification of data subjects for no longer than is necessary". This drives the retention defaults.
- **[V]** Art. 25(2): "by default, only personal data which are necessary for each specific purpose of the processing are processed". This drives masking on by default and `sendDefaultPii=false`.
- **[V]** Art. 17(1): "the right to obtain from the controller the erasure of personal data concerning him or her without undue delay". This drives the deletion API.
- **[V]** Art. 28(1): processors must provide "sufficient guarantees to implement appropriate technical and organisational measures". We are a processor, so we need a DPA and a sub-processor list.
- **[V]** Recital 85 / Art. 33: breach notification "not later than 72 hours".
- **[V]** Art. 44: transfers to third countries only under Chapter V conditions. This drives EU residency.

**India DPDP Act 2023 + DPDP Rules 2025:**
- **[V]** The Rules were notified as G.S.R. 846(E), dated 13 Nov 2025. Rules 1, 2, and 17–21 apply immediately. Rule 4 (Consent Managers) applies after one year. **Rules 3, 5–16, 22, and 23 apply eighteen months after publication** ([MeitY PDF](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf)). That points to mid-May 2027 [A] for the date arithmetic.
- **[V]** Rule 6, security safeguards: "encryption, obfuscation, masking or the use of virtual tokens"; access logs; "retain such logs and personal data for a period of one year".
- **[V]** Rule 7: inform the Board "within seventy-two hours" of a breach.
- **[V]** Rule 8 + Third Schedule: erasure after a specified period, with notice "at least forty-eight hours before".
- **[V]** Rule 10: verifiable parental consent for children.
- **[V]** Rule 13: Significant Data Fiduciaries run an annual DPIA and audit, with possible localisation of specified data.
- **[V]** Rule 15: transfers abroad are subject to Central Government orders.
- **[A] Status uncertainty:**
  - Secondary sources report MeitY proposals (Jan 2026) to compress timelines ([Mondaq](https://www.mondaq.com/india/data-protection/1773554/meity-plans-to-cut-short-dpdp-compliance-timeline-and-notify-cross-border-restrictions-for-sdfs)).
  - A "Removal of Difficulties Order 2026" (gazette 7 Oct 2026) made textual amendments to Sections 9 and 10. India Briefing gives a 13 Mar 2027 date for those sections ([India Briefing](https://www.india-briefing.com/news/dpdp-removal-of-difficulties-order-2026-consent-data-audit-47274.html/)).
  - Not confirmed from MeitY or egazette in this session. **Unresolved.**

**Apple:**
- **[V]** Third-party SDKs can ship `PrivacyInfo.xcprivacy` declaring collected data types and required-reason APIs ([privacy manifest files](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files)).
- **[V]** SDKs on Apple's "commonly used" list (e.g. FirebaseCrashlytics) *must* include a manifest and a signature when binary. Sentry is not on the list ([third-party SDK requirements](https://developer.apple.com/support/third-party-SDK-requirements/)).
- **[P]** We ship a manifest and sign binaries regardless.

**Google Play Data safety:**
- **[V]** "Crash logs", "Diagnostics", and "Other app performance data" are data types. Screenshots fall under "App interactions".
- **[V]** SDK collection counts as the app's collection.
- **[V]** "Encryption in transit" can be declared only if it covers all data.
- **[V]** The deletion badge requires a deletion mechanism, or automatic deletion or anonymisation within 90 days ([Play Help 10787469](https://support.google.com/googleplay/android-developer/answer/10787469)).
- **[P]** We publish a ready-made Data safety and privacy-label mapping per enabled feature.

### 16.2 Controls [P]

| Control | Design |
|---|---|
| PII detection & scrubbing | On device: `beforeSend`, default denylist keys (password, token, authorization, cookie, card, cvv, ssn, aadhaar, pan), IP not collected by default. At the edge: regex and entropy detectors (emails, phone numbers, card numbers with Luhn, Aadhaar 12-digit with Verhoeff check [A], JWTs, bearer tokens), applied to messages, breadcrumbs, URLs (query values), and log bodies. Hashing option for `user.id`. Sentry strips authorization-like headers in replay network capture [V] §2.4 and we do likewise. |
| Replay privacy | Mask text, images, inputs, and WebViews by default. Respect `FLAG_SECURE` [A]. Server rejects segments without replay consent. Network bodies are opt-in per URL allow-list, as Sentry's `networkDetailAllowUrls` is [V]. |
| Consent | Three buckets: diagnostics, replay, analytics. The SDK queues nothing until the consent state is known (configurable). Consent state is stamped on every envelope and enforced server-side. DPDP Consent Manager integration later (Rule 4) [P]. |
| Residency | Separate regional cells (EU, IN, US), each with its own ingest, Kafka, ClickHouse, S3, and Postgres. The DSN encodes the region. No cross-region replication of telemetry. Only control-plane metadata (org, billing) is global. |
| Tenant isolation | `project_id` on every row and in every ClickHouse `ORDER BY` prefix. Row policies per query. Separate S3 prefixes with per-tenant KMS keys for enterprise. |
| Encryption | TLS 1.2+ in transit. SSE-KMS at rest on S3. ClickHouse Cloud encryption (CMEK on Enterprise [V], ClickHouse pricing page). |
| Ingestion abuse | Public DSN is write-only. Per-key and per-IP rate limits. Spike protection (per-project hourly quota). Optional request signing for enterprise. Body size limits as in §2.6. |
| Retention | Plan-based (§8). Hard TTLs in ClickHouse (`TTL ts + INTERVAL n DAY`) and S3 lifecycle rules. |
| Deletion (Art. 17 / DPDP) | API by `user.id` / `did`: tombstone, then ClickHouse lightweight `DELETE` or a mutation batch, plus deletion of S3 objects indexed by replay_id and event_id. SLA 30 days [A]. Audit-logged. |

---

## 17. Cost at telemetry volumes (B14)

### 17.1 Assumptions [A]

- **"Events"** means all telemetry items. Split: 5% errors, 80% spans, 15% logs and session updates.
- **Volume tiers:**

| Tier | Events/mo | Errors | Spans | Replay sessions/mo | RUM sessions/mo |
|---|---|---|---|---|---|
| S | 1M | 50k | 800k | 10k | 100k |
| M | 10M | 500k | 8M | 100k | 1M |
| L | 100M | 5M | 80M | 1M | 10M |
| XL | 1B | 50M | 800M | 10M | 100M |

- **Event sizes:** average stored size in ClickHouse is 0.2 KB per event after compression (from 2 KB raw at an assumed 10× compression). Raw error payload in S3 is 5 KB gzip.
- **Replay:** average full replay 5 min × 7 KB/s ([V] Sentry measured rate) = **2.1 MB**. 60 segments per replay (5 s segments [V]).
- **Retention:** 90 days for everything (3× monthly volume stored).
- **Compute:**
  - Fargate ARM us-east-1: $0.03238 per vCPU-hour, $0.00356 per GB-hour [V] (AWS Price List API, `AmazonECS/current/us-east-1/index.json`, publication 2026-12-10). One 1 vCPU / 2 GB task ≈ $28.91/mo. One 2 vCPU / 4 GB symbolication task ≈ $57.83/mo (732 h/mo).
  - Task counts are sized by assumption: one ingest task ≈ 500 events/s, peak = 10× average.
- **ClickHouse Cloud:** Basic is 1 unit for S and M. Scale is 4 units (2 replicas × 16 GiB) for L and 16 units (2 replicas × 64 GiB) for XL [A]. Rates [V] §7.3. Backups at the same $25.30/TB-month [V].
- **Kafka:** MSK provisioned 3 × kafka.m7g.large at $0.204/h [V] for L and XL. Whether m7g.large is enough at XL peak (~7.7 MB/s) is [A]. None for S and M.
- **Not priced:** Postgres (RDS), load balancers and NAT, CDN, egress to dashboards, observability of the platform itself, staff. These are material at S and M [A].

### 17.2 Our infrastructure cost (USD/month, us-east-1)

Arithmetic per line item. "Naive" stores one S3 object per replay segment and per error. "Compacted" means one object per replay and batched error blobs (§10.2).

| Line item | S | M | L | XL |
|---|---|---|---|---|
| Ingest/processing tasks | 2 × 28.91 = **57.83** | 2 × 28.91 = **57.83** | 4 × 28.91 = **115.66** | 16 × 28.91 = **462.62** |
| Symbolication tasks | 1 × 57.83 = **57.83** | 1 × 57.83 = **57.83** | 2 × 57.83 = **115.66** | 6 × 57.83 = **346.97** |
| ClickHouse compute | 1 × 0.21811 × 732 = **159.66** | **159.66** | 4 × 0.29846 × 732 = **873.89** | 16 × 0.29846 × 732 = **3,495.56** |
| ClickHouse storage + backup | 0.6 GB → **0.03** | 6 GB → **0.30** | 60 GB × 2 × $25.30/TB = **3.04** | 600 GB × 2 × $25.30/TB = **30.36** |
| Kafka (MSK) | 0 | 0 | 3 × 0.204 × 732 + 300 GB × 0.10 = **477.98** | 447.98 + 1,500 GB × 0.10 = **597.98** |
| S3 replay storage | 10k × 2.1 MB × 3 = 63 GB × 0.023 = **1.45** | 630 GB → **14.49** | 6,300 GB → **144.90** | 63,000 GB: 51,200 × 0.023 + 11,800 × 0.022 = **1,437.20** |
| S3 replay PUTs (naive) | 600k × $0.005/1k = **3.00** | **30.00** | **300.00** | 600M → **3,000.00** |
| S3 raw error storage | 0.75 GB → **0.02** | 7.5 GB → **0.17** | 75 GB → **1.72** | 750 GB → **17.25** |
| S3 error PUTs (naive) | 50k → **0.25** | **2.50** | **25.00** | 50M → **250.00** |
| **Total (naive)** | **≈ $280** | **≈ $323** | **≈ $2,058** | **≈ $9,638** |
| **Total (compacted PUTs)** | **≈ $277** | **≈ $291** | **≈ $1,738** | **≈ $6,438** |

**[A] Readings:**
- S and M are dominated by fixed minimums (ClickHouse plus HA tasks). Sharing a cluster across tenants is mandatory for a profitable free tier.
- At XL, ClickHouse compute and replay storage and requests dominate. Shortening replay retention from 90 to 30 days cuts replay storage by two thirds (63 TB → 21 TB ≈ $483/mo).

### 17.3 Competitor list prices for the same volumes (USD/month)

Assumption: tiered rates are applied marginally per band; Sentry's docs don't say marginal vs whole-volume [V].

| Vendor (components priced) | S | M | L | XL |
|---|---|---|---|---|
| **Sentry Team (annual/reserved):** $26 base + errors (50k incl.; $0.00029 / $0.000175 / $0.00015 / $0.00013 / $0.00012 bands) + replays (50 incl.; $0.003 / $0.00285 / $0.002565 / $0.002309 / $0.001962) + spans (5M incl.; $0.0000016 / $0.0000014) [V] | 26 + 0 + 29 + 0 = **$55** | 26 + 84 + 286 + 5 = **$401** | 26 + 759 + 2,568 + 120 = **$3,474** | 26 + 6,410 + 21,441 + 1,132 = **$29,008** |
| **PostHog:** exceptions + mobile recordings, tiered per §3 [V] | 0 + 75 = **$75** | 108 + 570 = **$678** | 738 + 3,460 = **$4,198** | 6,038 + 30,460 = **$36,498** |
| **Datadog (annual):** RUM Measure $0.15/1k sessions + Session Replay $2.50/1k + Error Tracking ($25 + tiers) [V] | 15 + 25 + 25 = **$65** | 150 + 250 + 121 = **$522** | 1,500 + 2,500 + 886 = **$4,886** | 15,000 + 25,000 + 5,936 = **$45,936** |
| **Embrace Pro:** $80 per 100k sessions [A] (rate reported for the first 5M sessions only) | **$80** | **$800** | **$8,000** | **$80,000** (outside published band [A]) |
| **Firebase Crashlytics + Performance** [V] | $0 | $0 | $0 | $0 (no replay, no tracing) |

**Caveats [A]:**
- Datadog Error Tracking is "included for APM traces and RUM events at no additional cost" [V], so mobile errors may cost $0 there.
- RUM *Investigate* ($3/1k [V]) is needed for retaining searchable sessions, which raises Datadog L by up to $30k if every session is retained.
- Sentry Business doubles error unit prices [V] ([pricing docs](https://docs.sentry.io/pricing/)).
- Enterprise discounts are not public.

---

## 18. Roadmap (B14)

### MVP (≈ 4–6 months after the OTA MVP; observability for RN/Expo + native hosts) [P]

1. SDKs: Android (Kotlin), iOS (Swift), RN/Expo facade. Crashes (JVM, NDK, Mach/signal), JS errors and unhandled rejections, ANR (watchdog + AppExitInfo), iOS hangs, breadcrumbs, sessions, offline queue.
2. Release identity shared with the OTA adapter, plus a `ReleaseIdentityProvider`.
3. Symbolication: source maps (Debug IDs), R8 mapping, dSYM. CLI upload integrated into `ota release`.
4. Ingest edge, then SQS/outbox, then processor, then ClickHouse Cloud, Postgres, and S3. One region (EU or IN, chosen per first customers).
5. Issues: grouping v1, first/last seen, users affected, assign, resolve (incl. "resolved in OTA update"), ignore, regression.
6. Release health per `release_key`: crash-free sessions and users, adoption, OTA funnel, and **auto-pause** with the guards in §13.3. Rollback stays manual.
7. Alerts: new issue, regression, crash-free drop, OTA install failure. Email, Slack, webhook.
8. Privacy: scrubbing on device and at the edge, consent buckets, deletion API, retention TTLs, Apple privacy manifest, Play Data safety guide.

### V1 (+6 months) [P]

Performance (app start, TTID/TTFD, frames, HTTP spans), OTLP ingest + W3C propagation to backends, session replay (screenshot, mask on by default, on-error buffer), logs, Flutter and Capacitor SDKs, auto-rollback (opt-in, adapter-gated), Teams, Discord, PagerDuty, Jira, GitHub, a second region, Kafka/Redpanda once the L tier is reached.

### Enterprise (+12 months and beyond) [P]

Regional cells (EU, IN, US) with CMEK, SSO/SCIM, audit logs, custom retention, wireframe replay mode, Lynx SDK (after the masking spike), product analytics module, user feedback, AI debugging (grounded summaries, OTA-diff root cause), dedicated or BYOC ClickHouse, OpenSearch-backed log search, DPDP Consent Manager integration, SDF-grade DPIA support.

---

## 19. Unresolved questions

1. **FSL reuse:** will counsel approve using two-or-more-year-old Relay or Symbolicator versions under their Apache/MIT future licenses, and is the security-patch gap acceptable?
2. **DPDP commencement:** what are the definitive dates? Was the 18-month window shortened (Jan 2026 proposals; India Briefing's "13 Mar 2027" for Ss. 9–10)? Check egazette.gov.in directly. MeitY pages returned 403 to our fetcher.
3. **Embrace pricing:** the pricing page did not render for us. The $80/100k-sessions figure comes from a search snippet and needs direct confirmation.
4. **Lynx:**
   - Is there an API mapping Lynx elements to native views (needed for replay masking)?
   - What is the bundle source-map format, and how do we symbolicate Lynx JS stacks?
   - The iOS `LynxViewClient` equivalents still need a detailed read beyond the presence of `onReceivedError` in `platform/darwin`.
5. **opentelemetry-android maturity:**
   - What is the APK size and startup overhead of the OTel Java SDK on Android? Measure in a POC before deciding whether our Android core embeds OTel or only *speaks* OTLP.
   - When will the client-side semconv reach stable?
6. **Replay on Expo Go** and in Expo dev clients: is it confirmed unsupported? Verify against Expo and Sentry docs in a POC.
7. **ClickHouse sizing:** the assumed compute units for L and XL must be validated with a load test (insert rate, merges, p95 query latency for release-health queries).
8. **Rollout statistics:** what are realistic baseline crash rates per tenant? Those set N_min and time-to-decision for small apps (e.g. < 2k daily sessions may never reach the auto-action threshold, so human gates only).
9. **Sentry OTLP ingest:** we did not verify the extent to which Sentry accepts OTLP today.
10. **Apple Xcode Organizer** hang and launch metrics: is there an API to pull them, e.g. via App Store Connect? Not verified.
11. **Crashlytics ANR on Android:** which OS versions, and is it ApplicationExitInfo-based? The docs only say ANRs are reported.
12. **Play "screenshots" classification** for replay: is "App interactions" alone enough, or also "Photos and videos"? Needs Play policy confirmation.

---

## 20. Primary sources consulted (2026-12-22)

- Sentry docs:
  - [RN releases](https://docs.sentry.io/platforms/react-native/configuration/releases/)
  - [Expo source maps](https://docs.sentry.io/platforms/react-native/sourcemaps/uploading/expo/)
  - [CodePush](https://docs.sentry.io/platforms/react-native/sourcemaps/uploading/codepush/)
  - [Android ANR](https://docs.sentry.io/platforms/android/configuration/app-not-respond/)
  - [Apple app hangs](https://docs.sentry.io/platforms/apple/configuration/app-hangs/)
  - [RN replay](https://docs.sentry.io/platforms/react-native/session-replay/)
  - [Android replay privacy](https://docs.sentry.io/platforms/android/session-replay/privacy/)
  - [Replay overhead](https://docs.sentry.io/platforms/android/session-replay/performance-overhead/)
  - [Flutter replay](https://docs.sentry.io/platforms/dart/guides/flutter/session-replay/)
  - [Capacitor](https://docs.sentry.io/platforms/javascript/guides/capacitor/)
  - [Release health](https://docs.sentry.io/product/releases/health/)
  - [Android auto-instrumentation](https://docs.sentry.io/platforms/android/tracing/instrumentation/automatic-instrumentation/)
  - [RN TTID/TTFD](https://docs.sentry.io/platforms/react-native/tracing/instrumentation/time-to-display/)
  - [Mobile vitals](https://docs.sentry.io/product/dashboards/sentry-dashboards/mobile/mobile-vitals/)
  - [Grouping](https://docs.sentry.io/concepts/data-management/event-grouping/)
  - [Pricing](https://sentry.io/pricing/), [pricing docs](https://docs.sentry.io/pricing/)
- Sentry developer docs: [envelopes](https://develop.sentry.dev/sdk/data-model/envelopes/), [sessions](https://develop.sentry.dev/sdk/telemetry/sessions/), [replays](https://develop.sentry.dev/sdk/telemetry/replays/), [architecture](https://develop.sentry.dev/application-architecture/overview/), [self-hosted](https://develop.sentry.dev/self-hosted/)
- Source (pinned commits): see the snapshot table. Files linked inline.
- Standards: [OTLP](https://opentelemetry.io/docs/specs/otlp/), [semconv](https://opentelemetry.io/docs/specs/semconv/), [semconv mobile](https://opentelemetry.io/docs/specs/semconv/mobile/), [semconv app](https://opentelemetry.io/docs/specs/semconv/app/), [client-side semconv repo](https://github.com/open-telemetry/semantic-conventions-client-side), [otel-android](https://github.com/open-telemetry/opentelemetry-android), [otel-swift](https://github.com/open-telemetry/opentelemetry-swift), [W3C Trace Context](https://www.w3.org/TR/trace-context/)
- Platform: [Android ANR](https://developer.android.com/topic/performance/vitals/anr), [frozen frames](https://developer.android.com/topic/performance/vitals/frozen), [launch time](https://developer.android.com/topic/performance/vitals/launch-time), [vitals thresholds](https://developer.android.com/topic/performance/vitals), [crash](https://developer.android.com/topic/performance/vitals/crash), [Apple hangs](https://developer.apple.com/documentation/xcode/understanding-hangs-in-your-app), [MetricKit](https://developer.apple.com/documentation/metrickit), [privacy manifests](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files), [third-party SDK requirements](https://developer.apple.com/support/third-party-SDK-requirements/), [Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)
- Competitors: [Firebase pricing](https://firebase.google.com/pricing), [Crashlytics](https://firebase.google.com/docs/crashlytics), [Datadog price list](https://www.datadoghq.com/pricing/list/), [Datadog mobile replay](https://docs.datadoghq.com/real_user_monitoring/session_replay/mobile/), [Embrace Android SDK](https://github.com/embrace-io/embrace-android-sdk), [BugSnag pricing](https://www.bugsnag.com/pricing/), [PostHog pricing](https://posthog.com/pricing), [PostHog ingestion](https://posthog.com/docs/how-posthog-works/ingestion-pipeline), [PostHog mobile replay](https://posthog.com/docs/session-replay/mobile), [Luciq pricing](https://www.luciq.ai/pricing), [bitdrift pricing](https://bitdrift.io/pricing), [Grafana Faro RN](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/frontend-observability/mobile/react-native/)
- Cloud pricing: [ClickHouse Cloud](https://clickhouse.com/pricing), [AWS MSK](https://aws.amazon.com/msk/pricing/), AWS Price List API (S3 and ECS/Fargate, us-east-1)
- Legal: GDPR (EUR-Lex CELEX:32016R0679 PDF), [DPDP Rules 2025 (MeitY)](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf), [PIB backgrounder](https://pib.gov.in/PressReleasePage.aspx?PRID=2190655) (listed, not fetched), [FSL](https://fsl.software/)
- Statistics: [Johari et al., arXiv:1512.04922](https://arxiv.org/abs/1512.04922), [NIST e-Handbook 7.2.4.1](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm)
