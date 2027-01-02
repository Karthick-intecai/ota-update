# Crash SDK device proof (Phase 3.1)

Proves `@ota/observability` on a real emulator or simulator, against the local server.

```bash
poc/obs-e2e/run-android.sh rn-app     # or expo-app
poc/obs-e2e/run-ios.sh rn-app         # or expo-app (IOS_UDID=<udid>, default: the booted simulator)
```

Needs: `infra/` up, the server on `:4000` (`pnpm --filter @ota/server dev`), the CLI built
(`pnpm --filter @ota/cli build`), and a booted Android emulator or iOS simulator.

On a Mac with little memory, build with the emulator off, then run the cases on that build:

```bash
OTA_E2E_BUILD_ONLY=1 poc/obs-e2e/run-android.sh expo-app   # seed + build, then stop
# boot the emulator
OTA_E2E_REUSE=1 poc/obs-e2e/run-android.sh expo-app        # install + cases on the last build
```

The throwaway login and session for the reuse are kept in `$TMPDIR/ota-obs-e2e/`, outside the repo.

For one example app on one platform, `run.sh`:

1. Signs up a throwaway user, creates an org and project, logs the CLI in, and runs `ota init --create`
   in the example app. React Native: `ota init` must print the `dev.ota.ingestKey` line. Expo: it
   must add the `@ota/observability` plugin to `app.json`. The run then turns the crash-test hooks on
   and points `expo-updates` at the local server.
2. Builds a release app with the crash-test hooks on (`-PotaObsTestHooks=true`,
   `OTA_OBS_TEST_HOOKS=true`, or the plugin's `testHooks`). Without the flag, the hooks do nothing.
3. For each case, launches the app with `otaAction=<case>` (Android intent extra, iOS
   `-otaAction <case>`) and relaunches it so queued reports are sent. It then polls the app's events
   API for up to 90 seconds and checks the event's type, mechanism, native version and update id.

| Case                                      | Android                                               | iOS                          |
| ----------------------------------------- | ----------------------------------------------------- | ---------------------------- |
| `crash-js` (error thrown in a timer)      | `error` / `js`                                        | `error` / `js`               |
| `reject-js` (unhandled promise rejection) | `error` / `js_promise`                                | `error` / `js_promise`       |
| `crash-native`                            | `crash` / `jvm` (RuntimeException on main)            | `crash` / `signal` (SIGSEGV) |
| `freeze` (main thread blocked 20 s)       | `anr` / `anr` (the app is closed from the ANR dialog) | `hang` / `hang`              |

4. `rn-app` only: publishes an OTA update with `ota release --deploy production`, relaunches until
   the app runs it, and repeats `crash-js`. The event must carry the release id.
5. Reads every launch's `OTA_OBS_START mainMs=… cpuMs=…` line. It fails if the median main-thread
   CPU time (`cpuMs`) is above 5 ms; the wall-clock median (`mainMs`) is reported alongside, since on
   an emulator it also includes waits on the system during process start.

Results go to `docs/research/poc/phase-3-1-crash-sdk/<platform>-<app>/` (`results.csv`, each
event's JSON, device logs). The script puts back the files it changes in the example app
(`app.json`, `.gitignore`) and deletes `ota.json` and `keys/`.
