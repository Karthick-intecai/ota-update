# Phase 2.6: dashboard end-to-end run

**Result: PASS** (2026-12-27). `cd dashboard && npx playwright test`: 1 test, 27 s.

The run (`dashboard/e2e/dashboard.spec.ts`) starts its own server (:4400) and dashboard (:3100,
Next dev mode) against the local Postgres, SeaweedFS and Mailpit, then:

| Step | How | Checked |
|---|---|---|
| Sign up, verify, sign in | browser; the verification link read from Mailpit | lands on `/welcome` (no org yet) |
| Org, project, app | browser forms (React Native, Android only) | the app is listed |
| `ota login` | CLI with its own config dir; the code approved on `/device` in the browser | CLI exits 0 |
| `ota init`, `ota keys init`, 2 × `ota release --from bundle-android` | CLI, in a copy of the CLI's React Native fixture | two release ids |
| Deploy R1 at 100%, then R2 at 50% | "Deploy…" on each release row | card shows "About 50% of phones get this release." |
| 20 phones check in, then check again running what they got | `GET /v1/native/<app id>/manifest` with `currentUpdateId` on the second check | every phone got a release; some R2 |
| Funnel | release detail of R2 | Offered = Running = the number of phones that got R2 (9 and 13 in two runs) |
| Rollout 100% | slider, then Apply | "About 100% of phones get this release." |
| Pause, Resume | card buttons | badge Paused, then Live |
| Production rollback | "Rollback…" → typed `default` (button disabled before) | badge Rolled back; the next check returns `kind: rollback` |
| Invite | team page | invitation listed |
| CI token | project settings (fresh sign-in), production publish | "Copy your new token now"; token listed |

Screenshots (`phase-2-6-dashboard-e2e/`): projects and apps, app page, release detail, rollback
dialog, after rollback, team, CI tokens. The CI-token screenshot is taken after "Done", so no
token value is saved. The round "N" in the corner is Next's dev-mode indicator.

**Downloads read 0** in this run: the simulated phones only check for updates and don't fetch the
files. Downloads are counted from file requests, covered by the server tests
(`server/test/funnel-routes.test.ts`).

What it found while being written: the first runs typed into forms before React had loaded the
page (Next dev mode is slow to hydrate), so the browser did a plain form submit. The spec waits
for each page's loaded content before typing. No product change was needed.
