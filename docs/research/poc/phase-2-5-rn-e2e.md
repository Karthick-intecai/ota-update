# Phase 2.5 device runs: the React Native engine against the real server

**Date:** 2026-12-26 · **Branch:** `phase-2-rn-engine` · **Script:** [`poc/rn-e2e/run.sh`](../../../poc/rn-e2e/run.sh) `android|ios`

The bare React Native demo app (`examples/rn-app`, release build, hardened engine) against the real
server (`server/`), driven only by the `ota` CLI: a throwaway user approves `ota login` in the
browser half (`poc/expo-e2e/session.ts`), then `ota init --create`, `ota keys init`, `ota release
--deploy production` and `ota rollback`. The app was built with the values `ota init` and
`ota keys init` printed (passed as Gradle properties / Xcode settings).

The app checks through [`poc/rn-e2e/replay-proxy.ts`](../../../poc/rn-e2e/replay-proxy.ts) on :4100,
which passes everything to the server and records every release reply. For R4 it is armed to answer
every check with R1's recorded reply: correctly signed by the customer key, but older than what the
phone already has.

## Results

| Row | What happens | Android (API 37 emulator) | iOS (iPhone 17 Pro simulator, iOS 26.5) |
|---|---|---|---|
| R0 | fresh install launches the built-in bundle | PASS (1 launch) | PASS (1 launch) |
| R1 | `ota release --deploy production`: downloaded on launch 1, running on launch 2 | PASS (2) | PASS (2) |
| R2 | `ota rollback`: back to the built-in bundle | PASS (2) | PASS (2) |
| R3 | a newer release after the rollback installs | PASS (2) | PASS (2) |
| R4 | R1's signed reply replayed: refused, R3 keeps running | PASS: `OTA_CHECK result=Rejected(reason=replay: release 2 <= 4)` | PASS: same rejection |

Evidence per platform in [`phase-2-5-rn-e2e/android/`](phase-2-5-rn-e2e/android/) and
[`phase-2-5-rn-e2e/ios/`](phase-2-5-rn-e2e/ios/): `results.csv`, a screenshot and the engine log of
every row, the CLI output (`ota-init.out`, `ota-keys.out`, `ota-doctor.out`), and the proxy log
(R4's `REPLAY` lines).

## Found and fixed

- **An app's first release could never install.** The first run failed R1, R3 and R4: the server
  numbered an app's first release 0, and a fresh engine, whose highest accepted sequence starts at
  0, refused it as a replay (`replay: release 0 <= 0`). The unit tests used sequences from 1 up, so
  they missed it. Fixed on the server: sequence counters start at 2, since release numbers stay
  even (migration `0009_sequence_starts_at_two`, commit `fix(server): number an app's first
  release 2`).
- **Script:** signed file URLs point at the server (:4000), so the emulator needs
  `adb reverse` for :4000 as well as the proxy's :4100.

## Notes

- `ota doctor` reports the demo app's Android and iOS values as "set at build time, not checked",
  because the demo app fills them from Gradle properties and Xcode settings; the runtime version is
  therefore also in `ota.json`, which `ota release` reads.
- Every release took two launches to show, by design: launch 1 downloads and installs in the
  background, launch 2 runs it.

## Shortened torture run (Android)

[`poc/rn-e2e/torture.sh`](../../../poc/rn-e2e/torture.sh) `40`: the fault-injection build of the demo
app on the API 37 emulator, a new release published with `ota release --from` before every run (a
good or a crashing prebuilt bundle), faults from the device and from proxy switches standing in for
POC 2's test-server switches. Scoring as POC 2. Results:
[`phase-2-5-torture.csv`](phase-2-5-torture.csv); logs of every slow recovery and a 1-in-10 sample in
[`phase-2-5-rn-e2e/torture/`](phase-2-5-rn-e2e/torture/).

**40 runs: 0 bricks, 0 false rollbacks.**

| Fault (8 runs each) | What it does | Outcome |
|---|---|---|
| `kill_download` | downloads throttled to 30 KB/s, app killed 1–6 s in | 8 × previous bundle kept |
| `corrupt` | one flipped byte in the downloaded file | 7 × previous bundle, 1 × built-in (first run) |
| `exact_step` | engine kills itself at a named install step | 4 × new release, 4 × previous bundle |
| `crash` | the new release throws at load | 8 × rolled back to the previous bundle by the 2nd launch |
| `quick_kill` | user closes the app 2–6 s after the update's first launch | 8 × new release kept (Android 11+ exit reasons: not counted as a crash) |

Not repeated from POC 2: `bad_sig_hash` and `server_down` (the release bytes are now signed by the
customer and committed through the server's own checks, which the server tests cover), and the
iOS and API 30 batches (POC 2's 500 runs stand for the unchanged launch logic). The `quick_kill`
row exercises the new Android 11+ hardening; POC 2 saw 1 false rollback in 71 such runs, and 40 runs
are too few to measure that rate, only to show none happened here.
