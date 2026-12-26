# Phase 2.6 Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A minimal dashboard to watch and steer releases (apps, releases, deployments with slider, pause, rollback, an update funnel) and manage the team, CI tokens and keys.

**Architecture:** The server gains a funnel recorder fed by the existing device routes (offered / running / failed per release and device, download counts per release and day), a funnel read route, and an app-wide deployments route. The Next.js dashboard adds client pages on top of the existing `/v1` API with the session cookie.

**Tech Stack:** NestJS + Drizzle + Postgres (forced RLS), Vitest; Next.js 16 App Router, React 19, Tailwind CSS v4, Vitest + Testing Library; Playwright for one local end-to-end run.

**Spec:** `docs/superpowers/specs/2026-12-27-phase-2-dashboard-design.md` (§8 holds the settled rules).

## Global Constraints

- Every dashboard action goes through an existing or new `/v1` route; the server is the only permission authority (production changes need `env.act`). No private key material in the browser.
- Funnel stages: offered (distinct devices given the release), downloads (count of launch-file requests, 200 or 226), running (distinct devices reporting it current), failed (spec §8.2).
- Recording never fails a device request: savepoint inside the device route's `withTenant` transaction; errors logged.
- New tables `release_devices(org_id, release_id, device_id, offered_at, running_at, failed_at)` PK `(release_id, device_id)` and `release_downloads(org_id, release_id, day, count)` PK `(release_id, day)`, both with forced RLS like every tenant table; cleaned after 90 days.
- Dashboard routes: `/o/:org`, `/o/:org/p/:project`, `/o/:org/p/:project/a/:app`, `.../a/:app/r/:id`, `.../a/:app/settings`, `/o/:org/settings/team`, `/o/:org/p/:project/settings`. Signed-out → `/sign-in?next=<path>` after `/v1/me` answers 401.
- Rollout slider applies only on "Apply" (one `PATCH`), range 1–100. Production rollback dialog requires typing the channel name.
- Tailwind CSS v4, neutral palette, system font, max width 1100 px; labelled inputs, visible focus, dialogs close on Escape.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A device that checks many times a minute → still one `release_devices` row per release, no write amplification beyond one no-op upsert per check (Task 1 test).
2. The recorder throws (e.g. table missing) → the device still gets its 200/204 answer (Task 2 test).
3. A viewer clicks Rollback on production → the server's 403 message shows on the card and nothing changes (Task 6 test).
4. Session older than 15 minutes creates a CI token → the page explains to sign in again instead of a generic error (Task 8 test).
5. An org member of org A opens `/o/B/...` for an org they're not in → the page shows "not found or no access", no data from B (Task 4 test; server isolation suite in Task 3).

---

### Task 1: Funnel tables and recorder

**Files:**
- Create: `server/drizzle/0010_release_funnel.sql`, `server/src/db/schema/funnel.ts`, `server/src/funnel/recorder.ts`
- Modify: `server/src/db/schema/index.ts` (export), `server/src/db/definer.ts` or the RLS policy helpers if policies are listed there
- Test: `server/test/funnel-recorder.test.ts`

**Interfaces:**
- Produces: `recordCheck(tx, f: { orgId: string; appId: string; platform: 'android'|'ios'; runtimeVersion: string; deviceId: string; currentReleaseId?: string; offeredReleaseId?: string }): Promise<void>` and `recordDownload(tx, f: { orgId: string; appId: string; sha256: string; platform?: 'android'|'ios' }): Promise<void>` and `cleanupFunnel(db, olderThanDays = 90): Promise<{ devices: number; downloads: number }>` (cleanup runs per org through the same SECURITY DEFINER pattern as `patch_due_orgs`, or as the owner role if the existing cleanup jobs do so — follow what the patch worker does).

- [ ] **Step 1: Write the failing tests** in `funnel-recorder.test.ts` (real Postgres, `release-flow` helpers to publish releases R1 < R2 of one app):
  - `offered is recorded once per device and release` — 3 calls with `offeredReleaseId: R1` → one row, `offered_at` unchanged after the first.
  - `running is recorded for a committed release of this app, platform and runtime only` — currentReleaseId = R1 → `running_at` set; = another app's release / an unknown uuid / garbage → no row.
  - `failed: running R2, then reports R1 while R2 is the deployment's current` → R2 `failed_at` set.
  - `failed: running R2, then reports an unknown id (embedded)` → R2 `failed_at` set.
  - `not failed: running R1, then reports R2 (newer)`; `not failed: server rolled back R2's deployment, device reports embedded`.
  - `downloads count the launch file of the newest committed release of that platform` — two hits → count 2 for that release and today; an asset (non-launch) sha → nothing.
  - `cleanup removes rows older than 90 days` (age rows by updating timestamps, as the backend-core tests do).
  - `org B cannot read org A's funnel rows` (withTenant as B → 0 rows).
- [ ] **Step 2:** `cd server && npx vitest run test/funnel-recorder.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Migration (tables, PKs, `org_id` FKs to organizations with cascade, `release_id` FK with cascade, index `release_files(app_id, sha256)` if absent, RLS enable + force + the standard tenant policy), schema, recorder (upserts with `on conflict do update set x = coalesce(table.x, excluded.x)`), cleanup.
- [ ] **Step 4:** Same command → PASS; `npx vitest run test/db-guard.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(server): update funnel tables and recorder`.

### Task 2: Record from the device routes

**Files:**
- Modify: `server/src/native/native.controller.ts`, `server/src/expo/expo.controller.ts`, `server/src/delivery/assets.controller.ts` (or `assets.service.ts`), the patch-worker timer module (daily `cleanupFunnel`)
- Test: `server/test/funnel-routes.test.ts`

**Interfaces:**
- Consumes: Task 1 `recordCheck`, `recordDownload`, `cleanupFunnel`.

- [ ] **Step 1: Failing tests:**
  - native check answered with R1 → R1 offered for that `deviceId`; next check with `currentUpdateId=R1` → running.
  - expo check (`EAS-Client-ID`, `expo-current-update-id`) → same two stages.
  - a 204 answer and a rollback answer record no offered row.
  - `GET /v1/assets/:appId/<launch sha>` → downloads +1; a 226 patch to that file → +1 for the target release.
  - recorder failure does not fail the check: drop `release_devices` inside the test's own schema copy is too invasive — instead inject a failing recorder through the controller's provider (Nest testing override) → the check still answers 200 with the release.
- [ ] **Step 2:** `npx vitest run test/funnel-routes.test.ts` → FAIL.
- [ ] **Step 3:** In each device route, after `lookup` inside `withTenant`: `tx.transaction(async (sp) => recordCheck(sp, …)).catch(log)` (Drizzle nested transaction = savepoint). Asset route: record after a successful delivery. Daily cleanup on the existing worker timer (skip when `PATCH_WORKER=off`, as the worker does).
- [ ] **Step 4:** Same command → PASS; `npx vitest run test/native-manifest.test.ts test/expo-manifest.test.ts test/assets.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(server): record the update funnel from device checks`.

### Task 3: Funnel and app-deployments read routes

**Files:**
- Modify: `server/src/releases/releases.controller.ts` + service (funnel route; funnel numbers on list items), `server/src/deployments/*` (app-wide list), `server/test/helpers/world.ts` (permissions matrix rows), isolation suite, OpenAPI test expectations
- Test: `server/test/funnel-read.test.ts`

**Interfaces:**
- Produces:
  - `GET /v1/orgs/:org/projects/:project/apps/:app/releases/:id/funnel` → `{ offered: number; downloads: number; running: number; failed: number }` (`org.read`).
  - `ReleaseView` gains `funnel: { offered; downloads; running; failed }` on list and detail (one batched query per page).
  - `GET /v1/orgs/:org/projects/:project/apps/:app/deployments` → `AppDeploymentView[] = DeploymentView & { environment: string; channel: string }` (`org.read`), sorted by environment, channel, platform, runtime.

- [ ] **Step 1: Failing tests:** funnel numbers after a scripted check sequence; list items carry the same numbers; app deployments lists two channels' deployments; a viewer gets 200, a CI token without `read` on the env gets what the matrix says; org B gets 404 for org A's app.
- [ ] **Step 2:** `npx vitest run test/funnel-read.test.ts` → FAIL.
- [ ] **Step 3:** Implement; add both routes to the permissions matrix and isolation suite.
- [ ] **Step 4:** `npx vitest run test/funnel-read.test.ts test/permissions-matrix.test.ts test/isolation.test.ts test/openapi.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(server): funnel and app-wide deployments routes`.

### Task 4: Dashboard shell

**Files:**
- Create: `dashboard/app/globals.css` (Tailwind v4 `@import "tailwindcss"`), `dashboard/postcss.config.mjs`, `dashboard/lib/use-api.ts`, `dashboard/lib/session.tsx` (`RequireSession` provider: `/v1/me`, 401 → `/sign-in?next=`), `dashboard/components/top-bar.tsx`, `dashboard/app/o/[org]/layout.tsx`, `dashboard/app/o/[org]/page.tsx` (projects: list, create)
- Modify: `dashboard/app/layout.tsx` (globals.css), `dashboard/app/page.tsx` (`/` → last org from localStorage `ota.lastOrg`, else first org by name, else `/welcome`), `dashboard/package.json` (tailwindcss, @tailwindcss/postcss), sign-in page honours `next`
- Test: `dashboard/test/shell.test.tsx`

**Interfaces:**
- Produces: `useApi<T>(path: string | null): { data?: T; error?: ApiErrorBody; loading: boolean; refetch(): void }`; `<RequireSession>{children}</RequireSession>` exposing `useSession(): { user: { id; email; name } }`; `<TopBar org project? app? />`.

- [ ] **Step 1: Failing tests:** `/` redirects to stored org / first org by name / `/welcome`; a 401 from `/v1/me` redirects to `/sign-in?next=/o/acme`; `/o/acme` lists projects and creating one posts `{ name, slug }` and shows it; an org the user isn't in (404) shows "Not found or no access".
- [ ] **Step 2:** `cd dashboard && npx vitest run test/shell.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS; `pnpm --filter @ota/dashboard build` → exit 0.
- [ ] **Step 5:** Commit `feat(dashboard): shell, session guard, projects`.

### Task 5: Apps and the release list

**Files:**
- Create: `dashboard/app/o/[org]/p/[project]/page.tsx` (apps: list, create with name, slug, framework, platforms), `dashboard/app/o/[org]/p/[project]/a/[app]/page.tsx` (releases section), `dashboard/components/release-table.tsx`
- Test: `dashboard/test/apps-releases.test.tsx`

- [ ] **Step 1: Failing tests:** apps list shows framework and platforms; create posts the API's body and shows field errors from the server; the release table shows short id, platform, runtime, message, time and the four funnel numbers; "Load more" fetches `?cursor=<nextCursor>` and appends; empty state says to run `ota release`.
- [ ] **Step 2:** `npx vitest run test/apps-releases.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(dashboard): apps and releases`.

### Task 6: Deployments panel

**Files:**
- Create: `dashboard/components/deployment-card.tsx`, `dashboard/components/confirm-dialog.tsx`, `dashboard/components/deploy-dialog.tsx`
- Modify: the app page (panel from `GET .../apps/:app/deployments`; "Deploy…" on committed releases)
- Test: `dashboard/test/deployments.test.tsx`

- [ ] **Step 1: Failing tests:**
  - a card shows environment/channel/platform/runtime, current release, rollout %, state (live / paused / rolled back);
  - moving the slider sends nothing; "Apply" sends one `PATCH { rolloutPercent }` and refetches;
  - Pause/Resume send `PATCH { paused }`;
  - Rollback on staging asks to confirm; on production the confirm button is disabled until the channel name is typed; confirming sends `POST .../rollback`;
  - a 403 answer shows the server's message on the card (Review Focus 3);
  - "Deploy…" posts `PUT .../deployments/:platform/:runtime { releaseId, rolloutPercent }` to the chosen environment/channel;
  - the dialog closes on Escape and traps focus.
- [ ] **Step 2:** `npx vitest run test/deployments.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(dashboard): deployments panel`.

### Task 7: Release detail

**Files:**
- Create: `dashboard/app/o/[org]/p/[project]/a/[app]/r/[id]/page.tsx`, `dashboard/components/funnel.tsx`
- Test: `dashboard/test/release-detail.test.tsx`

- [ ] **Step 1: Failing tests:** facts (id, platform, runtime, sequence, message, created), files table (path, size, short sha), funnel shows offered/downloads/running/failed with bars relative to offered and the "offered, not running" number, deployments filtered to this release; an unknown release shows "Not found".
- [ ] **Step 2:** `npx vitest run test/release-detail.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(dashboard): release detail and funnel`.

### Task 8: App settings and CI tokens

**Files:**
- Create: `dashboard/app/o/[org]/p/[project]/a/[app]/settings/page.tsx` (keys: list, retire with confirm; app id and the setup values `ota init` prints for the app's framework), `dashboard/app/o/[org]/p/[project]/settings/page.tsx` (CI tokens)
- Test: `dashboard/test/settings.test.tsx`

- [ ] **Step 1: Failing tests:** keys list and retire; CI token form sends `{ name, expiresInDays, scopes: [{ env, actions }] }`; the created token is shown once with a copy button and is gone after closing; revoke; the server's "sign in again" error (fresh-session rule) shows a message with a link to `/sign-in?next=<this page>` (Review Focus 4).
- [ ] **Step 2:** `npx vitest run test/settings.test.tsx` → FAIL.
- [ ] **Step 3:** Implement (look up the exact error code the server returns for the fresh-session rule in `server/src/tokens/ci-tokens.*`).
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(dashboard): keys and CI tokens`.

### Task 9: Team

**Files:**
- Create: `dashboard/app/o/[org]/settings/team/page.tsx`
- Test: `dashboard/test/team.test.tsx`

- [ ] **Step 1: Failing tests:** members with roles; role change `PATCH members/:userId { role }`; remove with confirm; invite `{ email, role }` (roles admin, developer, viewer); invitations list with resend and revoke; transfer ownership (owner only control shown when `/v1/orgs/:org` says the user is owner) with confirm and `demoteSelf` checkbox; server errors shown inline.
- [ ] **Step 2:** `npx vitest run test/team.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(dashboard): team`.

### Task 10: End-to-end run, docs, full check

**Files:**
- Create: `dashboard/e2e/dashboard.spec.ts`, `dashboard/playwright.config.ts` (local only, not in CI; uses running server :4000 and dashboard :3000), evidence `docs/research/poc/phase-2-6-dashboard-e2e/` (screenshots), write-up `docs/research/poc/phase-2-6-dashboard-e2e.md`
- Modify: `dashboard/README.md` (or create), `docs/ROADMAP.md` (2.5 merged in PR #10; 2.6 status; hosting note: dashboard and API on one site), `cli/README.md` (CI tokens: create in the dashboard)

- [ ] **Step 1:** Playwright spec: sign up (Mailpit verification), org, project, app (React Native, android); `ota login` approved in the browser; `ota keys init`; two `ota release --from <fixture bundle>`; deploy R2 at 50% in the dashboard; curl native checks for 20 device ids (and `currentUpdateId` follow-ups) to fill the funnel; release detail shows non-zero offered and running; Apply rollout 100; Pause, Resume; production Rollback with typed channel name; invite a member; create a CI token. Screenshot each page.
- [ ] **Step 2:** `cd dashboard && npx playwright test` → all pass; write-up with the screenshots.
- [ ] **Step 3:** `pnpm lint && pnpm typecheck && npx turbo run test build --force` → exit 0.
- [ ] **Step 4:** Commit `test: Phase 2.6 dashboard end-to-end run; docs`.
