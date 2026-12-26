# Phase 2.4: device run with the `ota` CLI

Date: 2026-12-26. Result: **5/5 PASS** (Expo, Android emulator), plus one real React Native release.

Phase 2.3's emulator checks, re-run with the CLI in place of the throwaway `publish.ts` (deleted).
Runner: `poc/expo-e2e/run.sh`. Only the browser half of `ota login` is scripted
(`poc/expo-e2e/session.ts`: sign up a test user, approve the login code, create the org and project).

## Flow

1. `ota login --server http://localhost:4000 --no-browser`, approved by the test user.
2. `ota init --org … --project shop --app sdk58 --create --platforms android` (no `--server`: it uses
   the one saved login) → `ota.json` and the `updates` block.
3. `ota keys init` → RSA key, 10-year certificate, public key registered.
4. The app config takes the printed URL and the new certificate; `npx expo prebuild`; `ota doctor`; Gradle build.
5. D1, D2, D4: `ota release --deploy production`. D3: `ota rollback`.

## Results

| Check | Result | Launches |
|---|---|---|
| D0 first launch runs the built-in bundle | PASS | 1 |
| D1 release installs | PASS | 2 |
| D2 release arrives as a bsdiff patch (`226` in the server log) | PASS | 2 |
| D3 rollback to the built-in bundle | PASS | 2 |
| D4 release after a rollback installs | PASS | 2 |

`ota release` uploaded 2 files for D1 and 1 file for D2 and D4 (the unchanged asset was already on
the server). Evidence: `phase-2-4-cli-e2e/` (screenshots, logcat, CLI logs, `ota doctor` output).

**React Native:** `ota init --create`, `ota keys init` and `ota release --platform android` on
`examples/rn-app` bundled with Metro, compiled with the app's `hermesc`, signed with Ed25519 and
committed (4 files, runtime `poc-2`): `rn-release.out`, `rn-release.log`. The device side is build 5.

## Found by the run (fixed, with tests)

- **`ota init` asked for `--server` again right after `ota login`.** It now uses the server of the
  only saved login (`init.test.ts`).
- **`ota doctor` said `codeSigningMetadata` was unset.** `expo config --type public` leaves out the
  code-signing settings (correct for manifests); doctor now reads `--type prebuild`, the config the
  native app is built from. The `ota-doctor.out` in the evidence is from before this fix.
