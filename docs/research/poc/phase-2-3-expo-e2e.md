# Phase 2.3: Expo end to end on the Android emulator

Date: 2026-12-26. **Verdict: PASS, 5/5.**

The stock SDK 58 Expo app from POC 1 (`poc/expo-apps/sdk-58`, unmodified `expo-updates`) updated, patched, rolled back and updated again from the real backend (`server/`), with releases published through the release pipeline's API. The server relayed the customer-signed manifest and rollback bytes; it signed nothing.

## Setup

- Server: `server/` on `:4000` with `PATCH_WORKER=on`, local Postgres, SeaweedFS and Mailpit.
- Publishing: [`poc/expo-e2e/publish.ts`](../../../poc/expo-e2e/publish.ts) drives the API the way the CLI (build 4) will. It signs up by email, verifies through Mailpit, signs in, creates an org, project and Expo app, and registers POC 1's RSA public key as `main`. Each release runs `expo export`, opens a draft, uploads only the missing files, signs the manifest and rollback with the RSA private key on this machine, commits, and deploys to `production/default`.
- App: prebuilt and built once with `updates.url = http://localhost:4000/v1/expo/<app id>/manifest`. The emulator reaches the Mac through `adb reverse tcp:4000 tcp:4000`.
- Driver: [`poc/expo-e2e/run.sh`](../../../poc/expo-e2e/run.sh). It reads the on-screen `BUNDLE:` label and `UPDATE:` id after cold starts.

## Results

| Check | Result | Cold starts | Release |
|---|---|---|---|
| D0: first launch runs the embedded update | PASS | 1 | – |
| D1: release 1 deployed → installs | PASS | 2 | `65ee8beb…` |
| D2: release 2 (one-word change) → installs **as a bsdiff patch** | PASS | 2 | `e96c1aae…` |
| D3: rollback → back to embedded | PASS | 2 | – |
| D4: release 3 after the rollback → installs | PASS | 2 | `87548e35…` |

Two cold starts is expected: the first downloads in the background, and the next one runs the update.

- **D2 patch:** the server sent the 1,518,595-byte launch bundle as a **307-byte** bsdiff patch from release 1 (`226`, [`D2-patch.server.txt`](phase-2-3-expo-e2e/D2-patch.server.txt)). The client applied it and showed release 2's id.
- **D3 → D4:** the stored rollback directive's fixed time didn't block the later release, as spec §6.8.1 expects.
- Evidence for each check: screenshot, screen text and `expo-updates` logcat in [`phase-2-3-expo-e2e/`](phase-2-3-expo-e2e/); [`results.csv`](phase-2-3-expo-e2e/results.csv).

## Findings

1. **The update URL is baked into the native project, not read at build time.** `expo prebuild` writes `updates.url` into `android/app/src/main/AndroidManifest.xml`. A Gradle build alone kept POC 4's URL, and the first two runs failed D1, D2 and D4 because of it (the app called `127.0.0.1:4300`). The driver now prebuilds before building and checks the manifest. The CLI's setup docs (build 4) should tell customers to prebuild after changing the URL.
2. **The `expo export` for a release must see the same app config as the build.** The test app's config needs `OTA_POC_HOST`, and the manifest's `extra.expoClient` should match the installed app. The first run's publish failed until the driver exported those settings for every release.
3. **No server change was needed for the device run** beyond one log line for each patch served (`226 bsdiff <sha> from release <id>`).
