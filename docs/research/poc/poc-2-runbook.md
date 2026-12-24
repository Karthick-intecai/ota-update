# POC 2 runbook: goal experiments

How each goal (spec `docs/superpowers/specs/2026-12-23-poc-2-rn-update-engine-design.md`) is exercised and judged.
Driver: `poc/rn-harness/experiments.sh`. Results: `poc-2-results.csv`. Evidence: `poc-2-evidence/<platform>-<goal>.{log,png}` and `<platform>-run.log`.

| Goal | Experiment | Steps | PASS when (from the logs) |
|---|---|---|---|
| 1 Installs an update | G1 | publish v2; cold launch (check installs); cold launch | second launch logs `OTA_RENDERED id=<v2 id>` |
| 2 Updates assets | G2 | publish v3 with logo B; launch; launch | `OTA_RENDERED id=<v3 id>`; screenshot shows logo B |
| 3 Rejects bad signature | G3a | server `tamperSignature`; publish v4; launch; launch | check logs `Rejected`; next launch still renders v3 |
| 3 Rejects bad file hash | G3b | server `tamperFileHash`; publish v4b; launch; launch | check logs `Rejected(… sha256 mismatch …)`; next launch still renders v3 |
| 4 Rolls back a crashing update | G4 | publish v5 (throws at load); launch (installs); up to 3 launches | v5 launched (`OTA_LAUNCH id=<v5>`), then `OTA_RENDERED id=<v3 id>` within 3 launches |
| 5 Obeys a server rollback | G5 | server `rollBackToEmbedded`; launch; launch | `OTA_RENDERED id=embedded` |
| 6 Survives server down | G6 | stop the server; launch | `OTA_RENDERED id=embedded` and the check logs `Failed` (connection refused) |
| 7 Survives a kill mid-download | G7 | server throttled to 20 kB/s; publish v6; launch; kill after 6 s; unthrottle; launch; launch | first relaunch renders `embedded` (the app starts), second renders v6 |

Each goal row in the CSV links its log. G3 has two rows (a: signature, b: hash), so there are 8 rows per platform.

## Harness lesson

The first Android run reported G6 PASS while the server was still up: the harness had recorded a wrapper shell's pid instead of the server's. `lib.sh` now records node's own pid and `server_stop` fails loudly if port 4200 still answers, and G6 additionally requires a `Failed` check. Both platforms were re-run after the fix; only the re-run is committed.
