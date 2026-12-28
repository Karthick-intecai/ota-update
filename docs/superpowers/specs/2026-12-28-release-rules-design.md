# Release rules: who can release, optional approval (build B)

Date: 2026-12-28. Status: approved in conversation (decisions of 2026-12-28), written up here.

## Intent

An organization owner wants developers to ship OTA updates without handing them the keys to
production, and optionally to look at a production release before it reaches users. Today the rule
is fixed in code: developers deploy to development and staging, only admins and the owner deploy
to production (`PRODUCTION_ADMIN_ONLY` in `server/src/authz/permissions.ts`). This build makes that
rule a setting per environment and adds an optional approval step.

## Goals

1. **Who can release, per environment of each app**, one of:
   - `admins`: admins and the owner (today's production rule);
   - `selected`: admins, the owner, and developers the owner/admins pick;
   - `developers`: every developer, admin and owner (today's development/staging rule).
   Viewers never release.
2. **Require approval**, per environment, off by default. When on, a deployment made by a
   developer or a CI token becomes a **pending request**; an admin or the owner approves or rejects
   it in the dashboard. Approved → it goes live exactly as a direct deployment would.
3. **No change on upgrade.** Existing environments get `developers` for development and staging,
   `admins` for production, approval off: identical behaviour to today.
4. The CLI and CI keep working: `ota release --deploy production` prints that the release is
   waiting for approval and exits 0.

## Non-goals

- Approval for rollout changes, pause/resume and rollback. These stay direct for anyone allowed to
  release there: rollback and pause are emergency actions and must not wait for a person.
- Several approvers ("2 of 3"), approval comments threads, scheduled releases.
- 2FA or a fresh sign-in on approval (decided: no 2FA on approval).
- Approving from the CLI (dashboard only for now).

## Anti-goals

- A developer, or a CI token, must never get a release live on an approval-required environment
  without an admin/owner's approval.
- Nobody approves their own request.
- An emergency rollback must never be blocked by the approval setting.

## Decisions

| # | Decision |
|---|---|
| D1 | Settings live on the existing `environments` rows (each app has development, staging, production). New columns `release_access` (`admins` \| `selected` \| `developers`) and `require_approval` (bool). Picked developers live in a new table `environment_releasers (org_id, environment_id, user_id)`. |
| D2 | `env.act` (deploy, rollout, pause, rollback) is decided from the environment's `release_access` instead of `PRODUCTION_ADMIN_ONLY`. Routes without an environment still fail closed as production-admin-only. `channel.write` keeps its current production rule. |
| D3 | Admin and owner deployments always go live directly, even with approval on: approval is for developers and CI tokens. This matches "developers release, I approve", and avoids a lone owner being stuck with no second approver. |
| D4 | Only `PUT …/deployments/:platform/:runtime` (point a channel at a release) is gated. When gated it answers **202** `{ status: 'pending_approval', request }` instead of 200, and changes nothing live. |
| D5 | One pending request per target (channel + platform + runtime). A new request for the same target **replaces** the older one (old status `superseded`). Pending requests **expire after 7 days** (status `expired`, computed on read and on approve). |
| D6 | Approve re-checks that the release still exists, is committed, and matches the target; then applies the deployment through the same code path as a direct PUT. Reject takes an optional reason (≤ 500 chars). The requester (person) may cancel their own pending request. |
| D7 | Approvers: admins and the owner of the org, from a browser session; never the requester (a personal token that requested can't approve as the same user). No 2FA / fresh-session requirement. |
| D8 | When a request is created, owner and admins get an email ("<user> wants to release <app> to production") with a link to the app page. The requester gets an email when it is approved or rejected (CI-token requests: nobody). |
| D9 | Changing release rules: new permission `release_rules.manage` (admins and owner, browser session only, sign-in within 15 minutes). Audit events: `release_rules.changed`, `deployment.requested`, `deployment.approved`, `deployment.rejected`, `deployment.request_cancelled`. |
| D10 | Picked developers who leave the org, or are demoted to viewer, simply stop matching (the check also requires role ≥ developer); rows are removed with the membership. |

## API

All under `/v1/orgs/:org/projects/:project/apps/:app`.

- `GET  /environments/:env/rules` → `{ releaseAccess, requireApproval, releasers: [{ userId, email, name }] }` — any member (`org.read`).
- `PUT  /environments/:env/rules` body `{ releaseAccess, requireApproval, releaserIds: string[] }` (`releaserIds` only meaningful for `selected`; ids must be current developers of the org, else 422) — `release_rules.manage`.
- `PUT  /environments/:env/channels/:channel/deployments/:platform/:runtime` — unchanged body; 200 as today, or 202 with a request when gated.
- `GET  /deployment-requests?status=pending|all` → newest first, each `{ id, env, channel, platform, runtimeVersion, releaseId, rolloutPercent, status, requestedBy: { kind: 'user'|'ci', id, name }, createdAt, expiresAt, decidedBy?, decidedAt?, reason? }` — `org.read`.
- `POST /deployment-requests/:id/approve` → the resulting deployment (200) — new permission `deployment.approve` (admin, owner; session only).
- `POST /deployment-requests/:id/reject` body `{ reason? }` — `deployment.approve`.
- `POST /deployment-requests/:id/cancel` — the requesting user only (session or personal token), any role.
- Errors: approving/rejecting a non-pending request → 409 `request_not_pending`; approving your own → 403 `self_approval`; release gone → 409 `release_unavailable`.

## CLI

`setDeployment` treats a 202 as success and prints:
`production/default android 1.0.0: waiting for approval (request <id>). An owner or admin can approve it at <dashboard URL>.`
`ota deploy` prints the same. Exit code 0.

## Dashboard

- App settings → new **Release rules** card: one row per environment with a "Who can release"
  select (Admins and owner / Admins, owner and chosen developers / All developers), a developer
  checklist when "chosen" is picked, and a "Require approval" switch. Editable by admins and owner;
  others see it read-only.
- App page → **Waiting for approval** section above deployments when there are pending requests:
  target, release, rollout, who asked, when; Approve / Reject (with optional reason) for admins and
  owner; Cancel for the requester.
- The deploy dialog shows "Sent for approval. An owner or admin will review it." on 202.

## Left to the builder

Copy wording beyond the strings above, layout of the settings card, email template wording,
ordering of list results beyond "newest first".
