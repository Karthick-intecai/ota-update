# POC 2 harness

Scripts that drive the POC 2 experiments against the demo app (`examples/rn-app`) and the test server (`poc/rn-server`).
Throwaway POC tooling, committed so the results can be re-run.

## Files

- `lib.sh`: shared helpers (server start/stop and switches, app install/launch, engine logs, screenshots). Source it with `PLATFORM=android|ios`.
- `experiments.sh <android|ios>`: goal experiments G1–G7. Writes `docs/research/poc/poc-2-results.csv` and `docs/research/poc/poc-2-evidence/<platform>-G*.{log,png}`.

## Prerequisites

1. `poc/rn-server/keys/private-key.pem` exists (`poc/rn-server/scripts/gen-keys.sh`; the app pins `public-key.raw.b64`).
2. A **release** build of the demo app pointed at your Mac's LAN IP (`ipconfig getifaddr en0`):
   - Android (Intel Mac emulator):
     `cd examples/rn-app/android && ./gradlew assembleRelease -PreactNativeArchitectures=x86_64 -PotaServerUrl=http://<ip>:4200`
   - iOS simulator (after `pod install` in `examples/rn-app/ios`):
     `xcodebuild -workspace OtaRnExample.xcworkspace -scheme OtaRnExample -configuration Release -sdk iphonesimulator -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build/dd OTA_SERVER_URL=http://<ip>:4200 build`
3. The Android emulator or the iOS simulator is booted. Override the defaults with `ANDROID_APK`, `IOS_APP`, `IOS_UDID`.
4. Nothing else is listening on port 4200 (the harness starts and stops its own server).

## Run

```
poc/rn-harness/experiments.sh android > docs/research/poc/poc-2-evidence/android-run.log
poc/rn-harness/experiments.sh ios     > docs/research/poc/poc-2-evidence/ios-run.log
```

The harness wipes `poc/rn-server/updates/`, reinstalls the app (fresh data), and runs G1–G7 in order; each experiment builds on the previous one (G3/G4 expect v3 from G2 to be last-known-good).

## How results are read

- The app logs `OTA_RENDERED id=<update id|embedded>` once its first screen has rendered (logcat tag `OTA`; iOS unified log subsystem `dev.ota.sdk`).
- The engine logs `OTA_LAUNCH`, `OTA_CHECK result=…`, `OTA_HEALTHY`, `OTA_LAUNCH_FAILED`.
- A goal passes only on the logged evidence listed in `docs/research/poc/poc-2-runbook.md`; screenshots are for humans.
