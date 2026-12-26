# Phase 2.6: Dashboard (minimal) — design

**Status:** approved approach (2026-12-27): funnel counted from update checks; Tailwind; built natively.
**Roadmap line:** "Dashboard (minimal): apps, releases, rollout slider, pause/rollback button, update
funnel (downloaded → installed → failed), team."

## 1. Intent

A beta customer runs `ota release` from their machine or CI, then watches and steers the rollout in a
browser: who got the release, whether it is running, whether phones are falling back, and a slider,
pause and rollback to react. Team owners invite colleagues and manage roles there too. The CLI stays
the way releases are made; the dashboard is where they are watched and steered.

**Goals**
- Navigate organization → project → app; create projects and apps.
- See an app's releases and each release's files and funnel.
- Steer each deployment (environment / channel / platform / runtime): rollout %, pause/resume,
  rollback, deploy a release.
- Team: members and roles, invitations, transfer ownership.
- App settings: signing keys (list, retire), CI tokens (create — shown once — list, revoke).
- An update funnel per release and platform, for Expo and React Native apps alike.

**Non-goals (this build)**
- Making releases from the browser (upload, signing): the CLI and CI do that; keys never leave the
  customer.
- Crash or error data (the observability module, Phase 4+), billing, SSO, audit-log browsing UI
  (the API exists; a page can come later), charts over time.
- Real-time updates: pages refresh on load and after an action.

**Anti-goals**
- The dashboard must never weaken the server's rules: every action goes through the existing routes
  and permission checks (production needs `env.act`), nothing is checked only in the browser.
- No private key material in the browser, ever.

## 2. What exists

- **Server routes** (all under `/v1`, session cookie accepted): orgs, projects, apps (+ environments,
  channels), releases (list, detail), deployments (list, `PUT` deploy, `PATCH` rollout/pause, `POST`
  rollback), keys (list, create, retire), CI tokens (list, create, revoke), members, invitations,
  transfer ownership, `GET /v1/me`, audit events.
- **CI tokens** can only be created from a session that signed in within the last 15 minutes
  (Phase 2.1 rule). The dashboard is such a session, so "Create CI token" works there; after 15
  minutes the server answers with its re-authentication error and the page asks the user to sign in
  again. This settles the open question from build 4: the rule stays.
- **Dashboard app:** Next.js 16 (App Router), React 19, Vitest; only the sign-in pages and
  `lib/api.ts` (fetch with the session cookie, typed error body). No styling library.
- **No update telemetry** exists. Every update check already carries what the funnel needs: the
  device id (`EAS-Client-ID` for Expo, `deviceId` for native) and the release the phone is running
  (`expo-current-update-id`, `currentUpdateId`).

## 3. Approaches (funnel data)

| | **Count from update checks (chosen)** | Phones send events |
|---|---|---|
| How | The device routes record, per release and device: offered, running; the asset route counts launch-file downloads per release | Engines post downloaded / installed / rolled-back events |
| Expo | works: the stock client sends the same facts | doesn't: we can't change the stock client |
| Accuracy | "failed" inferred; numbers lag until the next check | exact |
| Work | server only | server + both engines + device runs |

Chosen by the user. Events from the engines can be added later for React Native without changing
the funnel's meaning.

## 4. Funnel

Stages per release (and so per platform, since a release has one platform):

1. **Offered** — distinct devices the server answered with this release.
2. **Downloaded** — requests that fetched this release's launch file (200 or a 226 patch). A count of
   downloads, not of devices: the file routes carry no device id for native, and a retry counts
   again. Labelled "downloads" in the UI.
3. **Running** — distinct devices whose later check reports this release as current.
4. **Failed** — distinct devices that reported this release as current and later report an older
   release of the same app, platform and runtime while this release is still the deployment's
   current (not rolled back by the server). That is the engine's own rollback after a crash.
   Devices that were offered it but never run it are shown as "offered, not running" (download or
   install didn't happen yet or failed silently); the dashboard does not guess which.

**Storage (Postgres, under the existing forced row-level security):**
- `release_devices(org_id, release_id, device_id, offered_at, running_at, failed_at)`, primary key
  `(release_id, device_id)`. Writes are upserts that only fill a null timestamp, so repeat checks
  cost one no-op write each.
- `release_downloads(org_id, release_id, day, count)`, primary key `(release_id, day)`, incremented
  by the asset route when it serves a file that is the launch file of a committed release. If the
  same launch file belongs to several releases of the app (republished bytes), it counts for the
  newest one of that platform.
- The device id is stored as sent (an opaque install id, not personal data). Rows are kept 90 days
  after `offered_at`; a daily cleanup runs with the patch worker's timer.
- Recording never fails a check: a write error is logged and the device still gets its answer.

**Reading:** `GET /v1/orgs/:org/projects/:project/apps/:app/releases/:id/funnel` → `{offered,
downloads, running, failed}`, needs `org.read`. The release list returns the same four numbers per
release, so the app page shows them without a call per row.

## 5. Pages

Routes under `/o/:org` (the org slug), all needing a signed-in session; a signed-out visit goes to
`/sign-in?next=…`. `/` sends a signed-in user to their last or first org, or to `/welcome` when they
have none.

- **Top bar:** org switcher, project and app breadcrumbs, the user menu (sign out).
- `/o/:org` — projects (create).
- `/o/:org/p/:project` — apps with framework and platforms (create: name, slug, framework,
  platforms).
- `/o/:org/p/:project/a/:app` — the app:
  - **Deployments panel:** one card per environment / channel / platform / runtime with the current
    release (id, message, time), rollout %, state (live, paused, rolled back). Controls:
    - rollout slider 1–100 with an "Apply" button (sends `PATCH`; not on every drag),
    - Pause / Resume,
    - Rollback, behind a dialog that names the environment and channel and needs the channel name
      typed for `production`,
    - errors from the server (e.g. 403 without production rights) shown on the card.
  - **Releases:** newest first: id (short), platform, runtime, message, created time, the funnel
    numbers, and "Deploy…" (choose environment/channel, rollout %) for a committed release.
- `/o/:org/p/:project/a/:app/r/:id` — release detail: facts, files (path, size, sha256 short), the
  funnel as four numbers with a bar each, and its deployments.
- `/o/:org/p/:project/a/:app/settings` — signing keys (key id, algorithm, status; retire with a
  confirm) and the app id plus the setup values `ota init` prints.
- `/o/:org/settings/team` — members (role change, remove), invitations (invite by email and role,
  resend, revoke), transfer ownership (owner only, confirm).
- `/o/:org/p/:project/settings` — CI tokens (create: name and environments as the API takes them; the
  token shown once with a copy button; list; revoke).

Permissions: the page shows every control the API exposes, and the server's 403 message appears
where an action is refused. (Hiding controls by role can come later; the server is the authority.)

**Look:** Tailwind CSS v4, a neutral palette, system font, one column up to 1100 px, tables for
lists, cards for deployments. Accessible: labelled inputs, focus rings, dialogs trap focus and close
on Escape.

**Data fetching:** client components calling `lib/api.ts` (the session cookie lives on the API's
origin). A tiny `useApi` hook (loading / error / data, refetch after an action). No new state
library.

## 6. Proof

- Server: Vitest tests against real Postgres for the funnel writes (each stage, idempotency, the
  failed rule, cross-org isolation, the 90-day cleanup) and the funnel and list routes; the
  permissions matrix and isolation suite extended.
- Dashboard: component tests (Vitest + Testing Library) for each page's states and the deployment
  controls, with `fetch` stubbed at the `api()` boundary.
- One end-to-end browser run (Playwright, local, not CI): sign up → org → project → app; publish two
  releases with the `ota` CLI; deploy at 50%; drive device checks with curl to fill the funnel;
  change the slider, pause, rollback; invite a member; create a CI token. Screenshots and a short
  write-up as evidence.

## 7. Left to the builder

Component structure, exact Tailwind classes, the funnel bar styling, empty and loading states,
how the org switcher remembers the last org (local storage is fine).

## 8. Settled after the builder check (the builder's questions; my calls unless noted)

1. **Unknown "current" ids.** A `currentReleaseId` that isn't a committed release of this app,
   platform and runtime (Expo's embedded update id, garbage, another app's release) records nothing
   as running, exactly as `lookup` already ignores it.
2. **Failed, precisely.** A device with a `running_at` row for release R gets `failed_at` when a later
   check of the same app, platform and runtime reports anything other than R or a newer release
   (an older release, the embedded bundle, an unknown id), while R is still the current release of
   a deployment for that platform and runtime and that deployment is not rolled back. That is the
   engine falling back on its own (to its last good update or to the built-in bundle). A server
   rollback, or a newer release, never marks R failed.
3. **Offered** counts only answers that carry that release (kind `release`). No-update answers,
   rollbacks and devices outside the rollout percentage record nothing as offered.
4. **Where writes happen.** In the device route, inside the same `withTenant` transaction right
   after `lookup`, wrapped in a savepoint: a recording error is logged and rolled back to the
   savepoint, and the device still gets its answer. No separate org context is needed.
5. **Downloads.** The asset route counts a request when the file it serves (200, or a 226 patch,
   which counts for the patch's target) is the `launch` file of a committed release of that app,
   found in `release_files` by (org, app, sha256, role = launch), newest committed release of that
   platform. Counted even if the requesting device was never offered it: it is a download count,
   labelled as such. An index on `release_files (app_id, sha256)` keeps it cheap if one isn't there.
6. **All of an app's deployments** come from a new route `GET .../apps/:app/deployments` (`org.read`)
   returning every deployment with its environment and channel names. The release detail page
   filters that list by release id. No call per channel.
7. **Hosting layout (for build 7, beta operations):** the dashboard and the API must be on the same
   site (e.g. `app.<domain>` and `api.<domain>`), because the session cookie is `SameSite=Lax` on the
   API's origin. Locally, `localhost:3000` and `localhost:4000` are the same site. A proxy is not
   needed for this build.
8. **Signed-out visits.** Next's middleware can't see the API's cookie, so pages call `/v1/me` and
   redirect to `/sign-in?next=…` on 401; a short loading state is acceptable.
9. **Who sees the funnel:** every org member (`org.read`). Device ids are opaque install ids. Both new
   tables (`release_devices`, `release_downloads`) are cleaned after 90 days (by `offered_at` and by
   `day`).
10. **Smaller:** the release list has "Load more" (it already pages with `nextCursor`); the list's
    funnel numbers come from one batched query per page; `/` picks the stored last org, else the
    first org by name; both new tables get a migration and an RLS policy (forced RLS, as every tenant
    table); the production rollback dialog asks for the channel's name (its slug) to be typed.
11. **CI token form** takes what the API takes: name, expiry in days (1–365), and per environment the
    actions `read` / `publish`.
