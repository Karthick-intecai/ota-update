# Observability test vectors (Phase 3.1)

The wire format every crash SDK writes and the server accepts. The server's zod schema
(`server/src/ingest/envelope.ts`) is the source of truth; these files are the contract the
Kotlin (`sdk/observability/android/core`) and Swift (`sdk/observability/ios`) tests check against.

| File | What it is |
|---|---|
| `js-error.json`, `native-crash-ios.json`, `anr-android.json`, `session.json` | Envelopes that must parse |
| `scrub-in.json` → `scrub-out.json` | One event before and after scrubbing |

Scrubbing (spec goal 11): any key whose lower-cased name contains `password`, `passwd`, `secret`,
`token`, `authorization`, `cookie`, `api_key`, `apikey` or `session` has its value replaced with
`[redacted]` inside `tags`, `contexts` and `breadcrumbs[].data`, at any depth; keys named `ip` or
`ipAddress` (any case) are removed. Identity, exception, threads and message are not scrubbed.

## Engine launch identity (`launch-identity.json`)

Written by the RN engine (Android `filesDir/ota/launch-identity.json`, iOS
`Application Support/ota/launch-identity.json`) after every launch decision; read by
`@ota/observability`:

```json
{ "v": 1, "pid": 4242, "updateId": "<release id>" , "runtimeVersion": "1.0.0", "channel": "production", "deviceId": "<uuid>" }
```

`updateId` is `"embedded"` when the built-in bundle runs. The crash SDK uses it only when `pid` is
its own process id.
