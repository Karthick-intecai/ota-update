# POC 1 runbook: Expo update server experiments

Use this to repeat the six experiments from `docs/superpowers/specs/2026-12-22-poc-1-expo-update-server-design.md` on any POC app and platform. Results go in `poc-1-results.csv` and evidence in `poc-1-evidence/`.

## Setup (once per session)

```bash
HOST=$(ipconfig getifaddr en0)
cd poc/expo-server
OTA_POC_BASE_URL=http://$HOST:4100 node src/main.ts | tee server.log   # leave running
```

- **Private key:** the server signs with `poc/expo-server/keys/private-key.pem`. That file isn't in git. If it's missing, regenerate it, and rebuild every app, because the certificate changes:
  `npx expo-updates codesigning:generate --key-output-directory keys --certificate-output-directory keys --certificate-validity-duration-years 10 --certificate-common-name "OTA POC"`
- **Switches:** experiment switches live in `poc/expo-server/updates/state.json`. Reset them with `echo '{}' > updates/state.json`.
- **Clean start per app × platform:** `rm -rf poc/expo-server/updates/poc-1 && echo '{}' > poc/expo-server/updates/state.json`, then uninstall the app from the device.

## Install the embedded (store) build

| Platform | Command (from `poc/expo-apps/sdk-NN`) |
|---|---|
| Android | `OTA_POC_HOST=$HOST npx expo run:android --variant release --no-bundler` |
| iOS | `OTA_POC_HOST=$HOST npx expo run:ios --configuration Release --no-bundler` |

Run builds one at a time; the Mac overloads when several native builds run in parallel.

**Check:** the screen shows `BUNDLE: embedded` and `EMBEDDED: true`, and `server.log` shows a GET `/api/manifest`.

## Relaunch

To relaunch, kill the app, then cold start it. expo-updates downloads during one launch and runs the update on the next, so you usually need to relaunch twice to see an update.

- **Android:** `adb shell am force-stop dev.ota.poc.sdkNN && adb shell monkey -p dev.ota.poc.sdkNN -c android.intent.category.LAUNCHER 1`
- **iOS:** `xcrun simctl terminate booted dev.ota.poc.sdkNN; xcrun simctl launch booted dev.ota.poc.sdkNN`

## Publish an update

Edit `LABEL` in `App.tsx`, then run `poc/expo-server/scripts/publish.sh poc/expo-apps/sdk-NN`. It prints the new update id.

## Client logs

- **Android:** `adb logcat -d | grep -i -E 'expo-updates|ExpoUpdates|dev.ota.poc'`
- **iOS:** `xcrun simctl spawn booted log show --last 5m --predicate 'process CONTAINS "sdkNN" OR subsystem CONTAINS "expo"' | grep -i update`

## Sequence (per app × platform, from a clean start)

| # | Steps | Pass when |
|---|---|---|
| E1 install | `LABEL='v2'`, publish, relaunch ×2 | Screen shows `BUNDLE: v2`, `EMBEDDED: false` |
| E3 patch | `LABEL='v3'`, publish, relaunch ×2 | `server.log` has a `"msg":"patch"` line for this platform with `baseUpdateId` = v2's id, and the screen shows `BUNDLE: v3`. Record `patchBytes` and `fullBytes`. If no `A-IM` was sent, record "client did not request a patch" |
| E2 tamper | `echo '{"tamperSignature":true}' > updates/state.json`, `LABEL='v4'`, publish, relaunch ×2, then `echo '{}' > updates/state.json` | Screen still shows `BUNDLE: v3`, and the client log shows a code-signing or signature error |
| E5 crash | `LABEL='v5-crash'` plus `throw new Error('poc crash')` at module top level, publish, relaunch up to ×3, then remove the throw | The app ends on the last good bundle (v3 or v4), and the client log shows error recovery. Record how many crashes a user would see |
| E4 rollback | `echo '{"rollBackToEmbedded":true}' > updates/state.json`, relaunch ×2, then `echo '{}' > updates/state.json` | Screen shows `BUNDLE: embedded`, `EMBEDDED: true` |
| E6 server down | `LABEL='v6'`, publish, relaunch ×2 (shows v6), stop the server, relaunch | The app starts normally and shows `BUNDLE: v6` |

**Recording:**
- Write one CSV row per experiment: `sdk,platform,experiment,result,evidence`.
- `result` is `PASS`, `FAIL` or `N/A` (with a reason).
- `evidence` points to a screenshot under `poc-1-evidence/` or quotes a log line.
