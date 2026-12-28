# Release Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Who can release" per environment and an optional "Require approval" step, with pending deployment requests that admins/owner approve in the dashboard.

**Architecture:** Settings are columns on `environments` plus an `environment_releasers` table; a `deployment_requests` table holds pending deployments. The authz guard decides `env.act` from the environment's settings (via a SECURITY DEFINER lookup, like `auth_resolve_membership`). The deployments service returns 202 with a request when approval applies; approving replays the same set-deployment path.

**Tech Stack:** NestJS + Fastify, Drizzle + Postgres RLS, Better Auth sessions, Vitest; Next.js 16 dashboard with Testing Library; commander CLI.

**Spec:** docs/superpowers/specs/2026-12-28-release-rules-design.md

## Global Constraints

- Defaults reproduce today exactly: development/staging `developers`, production `admins`, `require_approval = false`.
- `release_access` values: `admins` | `selected` | `developers`. Viewers never pass `env.act`.
- A route with `env.act` and no environment stays production-admin-only (fail closed).
- Only `PUT …/deployments/:platform/:runtime` is gated by approval; PATCH (rollout/pause) and POST rollback never are.
- Admin/owner deployments are never gated. Developer and CI-token deployments are gated when `require_approval` is on.
- Gated PUT answers 202 `{ "status": "pending_approval", "request": {…} }` and changes no deployment row.
- Pending request expiry: 7 days. One pending request per (channel, platform, runtime): a newer one sets the older to `superseded`.
- Request statuses: `pending`, `approved`, `rejected`, `cancelled`, `superseded`, `expired`.
- Errors: `request_not_pending` 409, `self_approval` 403, `release_unavailable` 409.
- New permissions: `release_rules.manage` (admin, owner; SESSION_ONLY; NEEDS_FRESH) and `deployment.approve` (admin, owner; SESSION_ONLY; not NEEDS_FRESH). No 2FA on approval.
- Audit actions: `release_rules.changed`, `deployment.requested`, `deployment.approved`, `deployment.rejected`, `deployment.request_cancelled`.
- New tables get RLS `tenant_isolation` on `org_id` and grants to `ota_app`, in the pattern of `drizzle/0006_release_rls_and_grants.sql`. Don't run prettier on `server/drizzle/`.
- CLI copy on 202: `<env>/<channel> <platform> <runtime>: waiting for approval (request <id>). An owner or admin can approve it at <dashboardUrl>/o/<org>/p/<project>/a/<app>.` Exit code 0.
- Dashboard copy: card title "Release rules"; select labels "Admins and owner", "Admins, owner and chosen developers", "All developers"; switch "Require approval"; section "Waiting for approval"; deploy dialog on 202 "Sent for approval. An owner or admin will review it."

## Review Focus

1. A developer on a `selected` environment who is not picked, or was picked and then demoted to viewer, gets 403 on PUT/PATCH/rollback.
2. A CI token with `publish` on production deploys while approval is on → 202, never a live change.
3. Approving a request whose release was superseded by a newer request, or that expired, → 409 `request_not_pending`; nothing changes live.
4. Rollback on an approval-required environment by an allowed developer works immediately (200).
5. Organization B's admin cannot list, approve or reject organization A's requests (404), and B's user ids are refused in A's `releaserIds` (422).

---

### Task 1: Schema, migrations, definer lookup

**Files:**
- Modify: `server/src/db/schema/tenancy.ts` (environments columns, `environmentReleasers`), `server/src/db/schema/releases.ts` (`deploymentRequests`)
- Create: generated migration `server/drizzle/0014_release_rules.sql`; custom `server/drizzle/0015_release_rules_rls_definer.sql`
- Modify: `server/src/db/definer.ts`
- Test: `server/test/db-definer.test.ts`, `server/test/isolation.test.ts` (new tables listed wherever tenant tables are enumerated)

**Interfaces:**
- Produces: `environments.releaseAccess: 'admins'|'selected'|'developers'` (not null; default computed by migration: production → `admins`, others → `developers`; column default `'developers'`), `environments.requireApproval: boolean` (default false).
- Produces: `environment_releasers (org_id uuid, environment_id uuid, user_id text, created_at)`, PK (environment_id, user_id), FK (environment_id, org_id) → environments cascade.
- Produces: `deployment_requests (id uuid pk, org_id, channel_id, platform, runtime_version, release_id, rollout_percent int, requested_by_user_id text null, requested_by_ci_token_id uuid null, status text, decided_by_user_id text null, decided_at tz null, reason text null, created_at tz, expires_at tz)`, check exactly one requester column set, status check over the six statuses, partial unique index on (channel_id, platform, runtime_version) where status = 'pending'.
- Produces: SQL function `auth_env_release_rule(p_org uuid, p_app_public_or_slug …, p_env text, p_user text) returns (release_access text, require_approval bool, picked bool)` SECURITY DEFINER, `search_path = public, pg_temp`, REVOKE PUBLIC / GRANT ota_app (match how routes address apps — read `resolveApp` / lookup helpers first and take the same identifiers), and `envReleaseRule(db, …): Promise<{ releaseAccess, requireApproval, picked } | undefined>` in `definer.ts`.

- [ ] Step 1: Write failing tests in `db-definer.test.ts`: migrated production row → `{releaseAccess:'admins', requireApproval:false, picked:false}`; staging → `developers`; a picked user on a `selected` env → `picked: true`; unknown app → `undefined`.
- [ ] Step 2: Run `cd server && npx vitest run test/db-definer.test.ts` — Expected: FAIL (function missing).
- [ ] Step 3: Schema + `npx drizzle-kit generate --name release_rules`, then `npx drizzle-kit generate --custom --name release_rules_rls_definer` and write RLS, grants, the backfill `UPDATE environments SET release_access = 'admins' WHERE name = 'production'`, and the function.
- [ ] Step 4: `npm run db:migrate` (or the repo's migrate script) and rerun the tests — Expected: PASS. Add the two new tables to the isolation test's tenant-table list and run `npx vitest run test/isolation.test.ts` — Expected: PASS.
- [ ] Step 5: Commit `feat(server): release rules and deployment requests schema`.

### Task 2: `env.act` decided by release rules

**Files:**
- Modify: `server/src/authz/permissions.ts`, `server/src/authz/authz.guard.ts`
- Test: `server/test/permissions.test.ts`, new `server/test/release-rules-authz.test.ts`, `server/test/helpers/world.ts` if routes are enumerated

**Interfaces:**
- Consumes: `envReleaseRule` (Task 1).
- Produces: `decide({ principal, role, permission, env, releaseRule? })` where `releaseRule?: { releaseAccess, picked }`. For `env.act` with `env` set and `releaseRule` given: owner/admin allow; developer allow iff `developers`, or `selected` && picked; viewer forbidden. Without `releaseRule` keep the old production-admin rule (fail closed). `channel.write` unchanged. CI unchanged (scopes).
- Produces: permissions `release_rules.manage` and `deployment.approve` added per Global Constraints (types, ADMIN list, SESSION_ONLY, NEEDS_FRESH for `release_rules.manage` only).

- [ ] Step 1: Failing unit tests in `permissions.test.ts` for each (role × releaseAccess × picked) cell of `env.act`, the no-rule fallback, and the two new permissions' role/session/fresh behaviour.
- [ ] Step 2: Failing HTTP tests in `release-rules-authz.test.ts`: developer PUT on production (default `admins`) → 403; after setting production to `developers` in the DB → 200; `selected` + not picked → 403; picked → 200; picked then demoted to viewer → 403 (Review Focus 1).
- [ ] Step 3: Run both — Expected: FAIL.
- [ ] Step 4: Implement: in the guard, when `requirement.permission === 'env.act'` and env and `params.app`/`params.project` are present, load `envReleaseRule` and pass it to `decide`.
- [ ] Step 5: Run `npx vitest run test/permissions.test.ts test/release-rules-authz.test.ts test/matrix.test.ts` — Expected: PASS.
- [ ] Step 6: Commit `feat(server): who can release is a per-environment setting`.

### Task 3: Release rules API

**Files:**
- Create: `server/src/release-rules/release-rules.controller.ts`, `release-rules.service.ts`, module wiring
- Test: new `server/test/release-rules.test.ts`; `server/test/openapi.test.ts` if routes are snapshotted

**Interfaces:**
- Produces: `GET`/`PUT /v1/orgs/:org/projects/:project/apps/:app/environments/:env/rules` per the spec's API section. PUT body `z.strictObject({ releaseAccess: z.enum([...]), requireApproval: z.boolean(), releaserIds: z.array(z.string()).max(200).default([]) })`. Replaces the releaser rows in one transaction; ids not belonging to a current developer of the org → 422 `validation_failed` with field `releaserIds`. Audit `release_rules.changed` with `changes` `{releaseAccess:{from,to}, requireApproval:{from,to}, releaserIds:{from,to}}` (only changed keys).

- [ ] Step 1: Failing tests: GET defaults; owner PUT then GET reflects it and writes the audit row; developer PUT → 403; stale session → `reauth_required`; personal token PUT → 403; an admin from another org's user id in `releaserIds` → 422 (Review Focus 5); a viewer id → 422.
- [ ] Step 2: Run — Expected: FAIL (404 route).
- [ ] Step 3: Implement.
- [ ] Step 4: Run `npx vitest run test/release-rules.test.ts test/openapi.test.ts` — Expected: PASS.
- [ ] Step 5: Commit `feat(server): release rules API`.

### Task 4: Deployment requests and approval

**Files:**
- Modify: `server/src/deployments/deployments.service.ts`, `deployments.controller.ts`
- Create: `server/src/deployments/requests.controller.ts`, `requests.service.ts`
- Modify: `server/src/mail/` usage (reuse `Mailer`), `server/src/audit` action list if typed
- Test: new `server/test/deployment-requests.test.ts`

**Interfaces:**
- Consumes: `envReleaseRule` (Task 1), `decide` (Task 2).
- Produces: `DeploymentsService.set` returns `{ kind: 'live', deployment } | { kind: 'pending', request }`; controller sends 200 with the deployment or 202 with `{ status: 'pending_approval', request }`. Gate: `requireApproval && (principal.kind === 'ci' || role === 'developer')`.
- Produces: `RequestView` (spec API shape) and routes `GET /deployment-requests`, `POST …/:id/approve|reject|cancel` under the app path. Approve applies via the same internal function `applySet(tx, …)` the live PUT uses (extract it), then marks `approved`; both in one transaction. Expired = `status = 'pending' AND expires_at <= now()`; list shows it as `expired`, approve answers 409 `request_not_pending`.
- Produces: emails per spec D8 (subject lines: `Release waiting for approval: <app> → <env>`, `Release approved: <app> → <env>`, `Release rejected: <app> → <env>`).

- [ ] Step 1: Failing tests: developer PUT with approval on → 202, no deployment row changes, `deployment.requested` audit, Mailpit has a message to the owner; CI token PUT → 202 (Review Focus 2); admin PUT → 200 directly; owner approves → deployment live with the request's release and rollout, requester emailed; developer approve → 403; approving own (an admin who... use a PAT-created request by a developer promoted to admin later) → 403 `self_approval`; second request for same target supersedes the first and approving the first → 409 (Review Focus 3); expired (set `expires_at` in the past) → 409; reject with reason → status rejected, requester emailed; cancel by requester → cancelled, by someone else → 403; developer rollback with approval on → 200 (Review Focus 4); org B admin on org A request ids → 404 (Review Focus 5).
- [ ] Step 2: Run `npx vitest run test/deployment-requests.test.ts` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run `npx vitest run test/deployment-requests.test.ts test/deployments.test.ts test/release-rules-authz.test.ts test/openapi.test.ts` — Expected: PASS.
- [ ] Step 5: Commit `feat(server): optional approval for deployments`.

### Task 5: CLI handles pending approval

**Files:**
- Modify: `cli/src/core/deploy.ts`, `cli/src/commands/release.ts`, `cli/src/commands/deployments.ts`
- Test: `cli/test/deployments.test.ts`, `cli/test/release.test.ts`

**Interfaces:**
- Produces: `setDeployment` returns `{ kind: 'live', deployment: DeploymentView } | { kind: 'pending', requestId: string }` (inspect the 202 body). Callers print the Global Constraints CLI copy for `pending`.

- [ ] Step 1: Failing tests against the real test server (as the existing CLI tests do): with production approval on and a developer's token, `ota release --deploy production` exits 0 and prints `waiting for approval (request `; `ota deploy` prints the same.
- [ ] Step 2: Run `cd cli && npx vitest run test/deployments.test.ts test/release.test.ts` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run again — Expected: PASS.
- [ ] Step 5: Commit `feat(cli): say when a deployment waits for approval`.

### Task 6: Dashboard — Release rules card

**Files:**
- Create: `dashboard/components/release-rules.tsx`
- Modify: `dashboard/app/o/[org]/p/[project]/a/[app]/settings/page.tsx`
- Test: new `dashboard/test/release-rules.test.tsx`

**Interfaces:**
- Consumes: rules API (Task 3), `GET /v1/orgs/:org/members` for the developer checklist.

- [ ] Step 1: Failing tests: three environment rows with their current values; owner changes production to "Admins, owner and chosen developers", ticks a developer, saves → `PUT …/environments/production/rules` with `{releaseAccess:'selected', requireApproval:false, releaserIds:['u2']}`; toggling "Require approval" sends `requireApproval:true`; a developer sees the values but no enabled controls; `reauth_required` shows "Sign in again" link to `signInPath(<settings path>)`.
- [ ] Step 2: Run `cd dashboard && npx vitest run test/release-rules.test.tsx` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run all dashboard tests, `npx tsc --noEmit`, eslint — Expected: PASS/clean.
- [ ] Step 5: Commit `feat(dashboard): release rules settings`.

### Task 7: Dashboard — Waiting for approval, deploy dialog

**Files:**
- Create: `dashboard/components/pending-requests.tsx`
- Modify: `dashboard/app/o/[org]/p/[project]/a/[app]/page.tsx`, `dashboard/components/deploy-dialog.tsx`
- Test: `dashboard/test/deployments.test.tsx` (or a new `pending-requests.test.tsx`)

**Interfaces:**
- Consumes: requests API (Task 4).

- [ ] Step 1: Failing tests: with one pending request the app page shows "Waiting for approval" with target, release id, rollout, requester; owner clicks Approve → `POST …/deployment-requests/<id>/approve` and the section and deployments refetch; Reject opens a dialog with optional reason → POST reject `{reason}`; the requester sees Cancel instead; a developer who isn't the requester sees no buttons; none pending → no section; deploy dialog receiving 202 shows "Sent for approval. An owner or admin will review it."
- [ ] Step 2: Run — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run all dashboard tests, typecheck, lint — Expected: PASS/clean.
- [ ] Step 5: Commit `feat(dashboard): approve or reject waiting releases`.

## Closing

- Root `pnpm lint && pnpm typecheck` — Expected: exit 0.
- Root `pnpm test` (keep the Mac awake: `caffeinate -i`) — Expected: all packages pass.
- Add a "Release rules" section to the manual smoke steps in `server/README.md`: set production to approval on, deploy as a developer from the CLI (waiting message), approve in the dashboard, see the deployment live; rollback as the developer works at once.
