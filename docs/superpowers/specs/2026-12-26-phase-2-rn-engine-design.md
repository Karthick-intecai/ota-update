# Phase 2.5 — React Native engine + SDK (design)

Date: 2026-12-26. Status: approach approved by the user ("patches later"); builder check done (§6.6).

## 1. Intent

A bare React Native beta app gets the same loop Expo got in build 3: `ota release` publishes, the
phone installs it, `ota rollback` takes it back, and nothing a user does (or a bad release does)
leaves the app unable to start. The engine is POC 2's Kotlin/Swift engine
(`sdk/android/ota-sdk`, `sdk/ios/Sources/OTASDK`) with the thin JS wrapper (`sdk/react-native`),
moved from POC 2's throwaway server protocol to the real server, and hardened with what POC 2
found (`docs/research/poc/poc-2-rn-update-engine.md` §7).

Success: the demo app (`examples/rn-app`) built with the SDK, on the Android emulator and the iOS
simulator, goes embedded → release → rollback → newer release using only `ota` commands against
`server/`; a replayed older release is refused; a shortened torture run bricks nothing.

## 2. Goals

1. **Server device route** for React Native (`framework = react-native`) apps.
2. **Engine on the real protocol:** new URLs, app id, channel, device id; the key `ota keys init`
   makes; the native-v1 signed format from build 2 (`server/src/releases/protocols/native-v1.ts`).
3. **Replay protection:** the engine refuses a release or rollback whose signed `sequence` is not
   higher than the last one it accepted.
4. **Hardening** from POC 2 §7: launch decision when React Native starts; JS `markHealthy()` as
   the main health signal; on Android 11+ a user-initiated exit is not an unhealthy launch.
5. **Setup:** the CLI prints exactly what to paste into the native project; the demo app is wired
   that way.

## 3. Non-goals

- bsdiff patches on device (own build after the dashboard; the server already builds patches).
- Reporting rollbacks/health to the server (needs the dashboard's analytics, build 6).
- Expo apps (build 3 covers them with stock `expo-updates`).
- Publishing the SDK to npm/Maven/CocoaPods (build 7).
- New Architecture-only APIs beyond what `examples/rn-app` already uses.

Anti-goals: an engine change that can brick an app; a server change that alters what Expo
devices receive; trusting anything not covered by the customer's signature.

## 4. Constraints

- Signing stays Ed25519 (POC 3: BouncyCastle below API 33, 36 KB, ~3.3 ms verify).
- The server relays the customer-signed bytes as stored and signs nothing (as build 3).
- Device routes are public, rate-limited, and resolve the app with `device_resolve_app`, then run
  under forced RLS (as build 3: `server/src/expo/expo.controller.ts`, `server/src/deployments/lookup.ts`).
- Android minSdk and iOS deployment target stay as the demo app has them.
- The engine's crash-safety rules from POC 2 stay (state written atomically; a launch attempt is
  counted before the bundle runs; the embedded bundle is always a valid fallback).

## 5. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | **Adapt the engine to a new `native-v1` device route** (chosen) | The engine already verifies a signed JSON payload; small protocol change, one route on the server |
| B | Make the engine speak the Expo Updates protocol and reuse `/v1/expo` | Multipart parsing and RSA certificates in the engine; Expo-specific rules leak into React Native |
| C | Keep POC 2's `/api/manifest` shape on the server | Copies a throwaway protocol into the product; no app id or channel |

## 6. Design

### 6.1 Device route

`GET /v1/native/:appId/manifest?platform=&runtimeVersion=&channel=&deviceId=&currentUpdateId=`

- `platform`: `android` | `ios`. `runtimeVersion`: 1–255 chars. `deviceId`: 1–128 chars.
  `channel`: `<env>` or `<env>/<channel>`, default `production/default`, same parsing and
  validation as the Expo `expo-channel-name` header. `currentUpdateId`: optional release id
  (anything else is ignored, as Expo's). A missing/invalid required field → 400.
- Rate limits: the same per-IP and per-device limiters as `/v1/expo/.../manifest`.
- App must exist, be `react-native`, and list the platform, else 404.
- Lookup: the shared `lookup()` (rollout bucket from `deviceId`, never offers an older release).
- Replies (all `cache-control: private, max-age=0`):
  - no update → **204**, no body
  - release → **200** `application/json`
    `{"kind":"release","payload":"<b64 description>","signature":"<b64>","keyId":"<id>"}`
  - rollback → **200** `{"kind":"rollback","payload":"<b64 rollback>","signature":"<b64>","keyId":"<id>"}`
  `payload` is exactly the stored signed bytes.
- Files: the signed payload already carries each file's `url` (`<assetBaseUrl>/<sha256>`), served by
  the existing `GET /v1/assets/:appId/:sha256`. Without `A-IM` that route serves full files, so no
  change is needed there.

### 6.2 Engine protocol

Config (Android `<meta-data>`, iOS Info.plist):

| Android | iOS | Value |
|---|---|---|
| `dev.ota.serverUrl` | `OTAServerURL` | server base URL (unchanged key) |
| `dev.ota.appId` | `OTAAppId` | app public id `app_…` (new) |
| `dev.ota.channel` | `OTAChannel` | optional, default `production` (new) |
| `dev.ota.runtimeVersion` | `OTARuntimeVersion` | unchanged |
| `dev.ota.publicKey` | `OTAPublicKey` | base64 of the 32 raw Ed25519 bytes (unchanged format) |

- Check: `GET <serverUrl>/v1/native/<appId>/manifest` with the query of §6.1. `deviceId` is a
  random UUID created on first use and kept in the engine's state store (survives updates, not
  reinstalls).
- Verify `signature` over the decoded `payload` with the configured key (as today), then by `kind`:
  - release: the payload must match native-v1 (§ server checker) and this platform and runtime.
    Files download from each file's signed `url`; each file's sha256 and size are checked (as today).
  - rollback: `type = rollBackToEmbedded`, matching platform and runtime.
- **Sequence:** the engine stores `highestSequence` (per runtime version, start 0). A release or
  rollback with `sequence <= highestSequence` is rejected as a replay and changes nothing. On
  accepting one, `highestSequence = sequence`. Rollback ordering uses `sequence`, replacing POC 2's
  `createdAt` comparison.
- Unknown `kind`, bad JSON, bad base64 → rejected, nothing changes.

### 6.3 Hardening

1. **Launch decision when React Native starts.** The launch-attempt bookkeeping (and choice of
   bundle) happens when React Native asks for the bundle (Android: the host's JS bundle file
   getter; iOS: `bundleURL()`), not in `Application.onCreate`. A process started for background
   work that never starts React Native counts nothing.
2. **`markHealthy()` from JS is the main signal**: the app calls it once its first screen is usable.
   The 10 s timer stays as the fallback (unchanged behavior when the app never calls it).
3. **Android 11+ exit reasons.** When deciding whether the previous attempt was unhealthy, the engine
   reads `ActivityManager.getHistoricalProcessExitReasons` for this package. If the last exit of
   that attempt's process was user-initiated or a normal exit (`REASON_USER_REQUESTED`,
   `REASON_USER_STOPPED`, `REASON_EXIT_SELF`), the attempt is not counted as unhealthy. Crashes,
   native crashes and ANRs still count. Below API 30, and on iOS, behavior is unchanged.

### 6.4 Setup

- `ota init` for React Native prints, on stdout, the values to paste: serverUrl, appId, channel,
  runtimeVersion, and (if a key exists) the public key in the engine's format; `ota keys init` on a
  React Native app prints the public-key value. Both print the Android `<meta-data>` lines and the
  iOS Info.plist keys.
- `ota doctor` (React Native) checks that the AndroidManifest / Info.plist values match ota.json
  and the server key, where those files exist.
- `examples/rn-app` is wired with these keys (server URL and key from build-time values, as today).

### 6.5 Proof

- Unit tests (Kotlin, Swift, server) for every rule in §6.1–6.3, including replay, bad kind, and
  exit-reason classification.
- Server tests: route replies, 400/404/429, cross-org isolation (as build 3).
- Device runs (Android emulator and iOS simulator), driven by `ota release` / `ota rollback` against
  `server/`: R0 embedded, R1 release installs, R2 rollback to embedded, R3 newer release installs,
  R4 a replayed older release payload (served by a stub in front of the server) is refused.
- A shortened torture run of the existing harness on the hardened engine: 0 bricks, false
  rollbacks reported.
- Evidence in `docs/research/poc/phase-2-5-rn-e2e/` plus a write-up.

### 6.6 Builder-check answers (my calls, 2026-12-26)

1. **Rollback means "back to the embedded bundle" only**, as in build 2. Going back to an older
   *release* is done by publishing it again (a new, higher sequence); the server never offers a
   release older than the device's, so the engine never needs to accept a lower sequence.
2. **Scope of `highestSequence`:** stored per (appId, runtimeVersion). It resets to 0 when either
   changes (a new binary with a new runtime, or a different app id). Sequences are per app on the
   server, across platforms and channels, so a later commit is always higher. Channel is baked into
   the binary; a device moved to a channel whose latest release is older than what it has keeps
   running what it has until that channel gets something newer (never bricks: the current bundle
   keeps working).
3. **The same rollback served again is a quiet no-op:** a rollback whose `sequence` equals
   `highestSequence` and which was already applied → treated as "no update", not logged as a
   rejection. A *release* with `sequence <= highestSequence`, or a rollback with a lower sequence,
   is a replay: rejected, logged, nothing changes. R4 checks the replay case.
4. **`currentUpdateId` while on the embedded bundle is omitted** (as today); `lookup()` already
   treats a missing or non-UUID value as "none".
5. **`keyId` is ignored by the engine** (logged only). One key is configured per build; rotation
   ships a new store build, as `ota keys rotate` already warns.
6. **No migration:** no production installs exist. The state store gets a new version; older POC 2
   state is discarded (the embedded bundle runs, the next check installs normally).
   `dev.ota.serverUrl` / `OTAServerURL` stay the server's base URL; the engine adds the path.
7. **One launch attempt per process:** the first bundle request in a process counts the attempt and
   picks the bundle; later calls in the same process (iOS `bundleURL()` again, reloads) return the
   same choice and count nothing.
8. **Exit reasons:** the engine stores the pid of each launch attempt. On the next start it looks for
   the exit record with that pid; only that record decides. No record (or below API 30) → the
   current behaviour.
9. **`ota doctor` (React Native)** reads only `android/app/src/main/AndroidManifest.xml` and the app
   target's main `Info.plist`. A value that is a build placeholder (`${…}` or `$(…)`) is reported as
   "set at build time, not checked", never as a failure.
10. **R4 stub and torture:** R4 uses a small Node proxy on the host (reached through `adb reverse` /
    the simulator's localhost) that records the R1 reply and serves it again after R3. The shortened
    torture run reuses POC 2's on-device faults (kills, crashing bundle) but publishes through
    `server/` with `ota release`; Android only, about 40 runs, gate 0 bricks.

## 7. Left to the builder

File layout inside the SDKs; how the torture harness is pointed at the new protocol; the exact
replay stub for R4; test names.
