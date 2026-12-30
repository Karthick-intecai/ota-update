# Phase 3: observability MVP — overview

Date: 2026-12-30. Roadmap: `docs/ROADMAP.md` (Phase 3). Research: `docs/research/ota-platform/03-observability.md`, REPORT §14.3, §15.3, §16.2, §25.2.

## Intent

Developers who ship OTA updates with us see when an update makes their app worse, and the platform
stops the rollout before most users get it. Crash and error reports from Android, iOS and React
Native / Expo apps are tied to the exact store build and OTA update that produced them.

Built now, before any live app: there are no partner apps and no always-on server yet; the platform
goes live after all phases are complete. Auto-pause is therefore proven with deliberate test crashes,
not real traffic.

## Builds, in order

Each build gets its own design and plan, like Phase 2.

1. **Crash SDK + ingest.** Native crashes, JavaScript errors, ANRs / hangs, breadcrumbs, sessions,
   an offline queue; a public write-only ingest address; scrubbing; storage.
2. **Readable stack traces.** `ota release` uploads source maps, R8 mappings and dSYMs; traces are
   symbolicated.
3. **Issues.** Grouping into issues, an issues page, "resolved in OTA update X", regressions reopen.
4. **Release health + auto-pause.** Per OTA update: crash-free sessions, crashed launches, failed
   installs; a 5-minute checker pauses a clearly worse rollout, with guards. Rollback stays manual.
5. **Alerts.** New issue, regression, auto-pause: email, Slack, webhook.
6. **MCP server.** Read-only tools plus pause; a local `ota mcp`.
7. **Privacy basics.** Scrubbing rules, consent, deletion, retention, Apple privacy manifest.

## Decisions

- **Event storage (approach A, chosen):** ClickHouse on the same VM as the rest of the stack, with a
  memory limit (1.5–2 GB) and a retention rule. The server writes and reads events through one
  interface, so ClickHouse can move to a second VM when real traffic needs it.
  - Considered: B, ClickHouse on a second free VM (isolation and disk, but a private link between
    two VMs without public IPs, two daily unseal/backup routines, for traffic we don't have);
    C, Postgres only (simplest, but release-health and grouping queries written twice and a
    migration mid-phase, against the research decision).
- **Testing:** local tests use `examples/expo-app` and `examples/rn-app`; the apps in
  `/Users/abcom/Developer/test-ota/` are only for tests against the free VM. A second free VM with
  the same size can be added if needed.
- **VM headroom (2026-12-30):** the stack uses about 1.6 GB of 8 GB RAM; `/data` has 5.4 GB free
  (Docker images and build cache can be pruned). Disk is the constraint to watch.

## Carried from Phase 2 (not part of Phase 3, noted so they are not lost)

- The React Native SDK does not install outside the repo (engine sources outside the package; bun
  local installs break Metro). New Phase 3 packages must be self-contained.
- The SDK README still documents customer-held keys; `ota init` doesn't warn when `expo-updates` is
  missing.
