# Phase 2.1: Backend Core — Design

**Status:** design, awaiting approval
**Roadmap item:** Phase 2, build 1 ("Backend core") in [`docs/ROADMAP.md`](../../ROADMAP.md)
**Code:** `server/` (production code, test-first). The minimal sign-in pages go in `dashboard/`.

## 1. Intent

The backend core is the foundation the rest of the OTA MVP sits on. A design partner's team can:

- sign up
- create an organization
- invite teammates with a role
- create projects and apps
- register each app's public signing keys
- create tokens for the CLI and CI

Everything they do is audit-logged, and no customer can ever see another customer's data.

The release pipeline (build 2), the Expo adapter (3), the CLI (4), the React Native SDK (5) and the dashboard (6) all build on this. None of them is in this build.

**Why now:** the beta's success bar is 3–5 design-partner apps updating in production with zero bricks. Partners will only put real apps on a platform whose accounts, roles and tenant isolation are trustworthy from day one. Roadmap principle 5: "Signing, signature checks and tenant isolation are in from the first working version."

## 2. Goals, non-goals, anti-goals

**Goals**

1. **Three sign-in methods:** Google, GitHub, and email + password. Email verification, password reset, and optional two-factor codes (an authenticator app, TOTP).
2. **The hierarchy:** organization → projects → apps → environments → channels.
3. **Four organization roles** (owner, admin, developer, viewer), enforced on every API call.
4. **Invitations** by email, accepted with any sign-in method whose verified email matches.
5. **Tokens:**
   - a browser-approved CLI login (device flow) that produces a personal token
   - project-scoped CI tokens with explicit permissions and an expiry
6. **App public signing keys:** register, list, retire. Private keys never touch the server.
7. **An append-only audit log** of every change: who, what, when, from which token or session.
8. **Tenant isolation, two walls:**
   - in code, the URL may *name* an organization, but only the credential can prove access to it: a membership for a user, or the token's project for a CI token. The database is told the organization only after that check
   - in Postgres, row-level security (RLS) blocks cross-tenant rows even if the code has a bug
   - a test suite tries to break both on purpose

**Non-goals (later builds)**

- releases, uploads, the patch worker, device endpoints (build 2)
- the full dashboard (build 6); only the minimal auth pages are here
- the `ota` CLI itself (build 4); this build ships the server side of `ota login` and proves it with an HTTP-level test
- billing (beta operations)
- magic links, passkeys, enterprise SSO/SAML, SCIM
- OIDC workload federation for CI (short-lived CI tokens without stored secrets)
- per-project roles, custom roles
- deleting an organization or a user (data deletion and GDPR flows come before the public launch)
- a hosted deployment

**Anti-goals (failure even if it "works")**

- Any path where a user, token or bug in one organization reads or changes another organization's rows.
- Linking two sign-ins into one account through an email the provider did not verify (an account-takeover path).
- Storing any secret readable: passwords, token values, two-factor secrets in plain text, private signing keys.
- An audit log that the application itself can edit or delete.
- Tenancy or permissions living inside a third-party auth library's tables. Those are the product's security core and must be ours.

## 3. Constraints

- **Stack (Phase 0):**
  - `server/` is NestJS (the repo's `@nestjs/*` ^12.7.4) on the Fastify adapter, TypeScript, tested with Vitest through `app.inject()`
  - Node 24 (the Mac has v24.17.0)
  - PostgreSQL 17 from `infra/docker-compose.yml`
- **Local first:** no cloud accounts. Email goes to a local mail catcher. Google and GitHub sign-in work locally once the user creates two free OAuth apps; automated tests never call Google or GitHub.
- **CI** already starts Postgres before tests (POC 4), so database tests run on every pull request.
- **Signing decision (2026-12-25):** customers hold their private keys. The server stores public keys only. Signing is required for every app on every plan; the release pipeline enforces it.
- **Threat model:** research doc `docs/research/ota-platform/02-competitors-security-cost.md` §4, especially:
  - T2: account takeover
  - T11: cross-tenant read
  - T17: tenant breakout through a missing tenant filter

## 4. Approaches considered

### 4.1 Sign-in

| Option | Trade-off |
|---|---|
| **A. Open-source auth library in our own Postgres (Better Auth)** | Has Google, GitHub, email + password, verification, reset, TOTP two-factor, device authorization and rate limiting. Runs locally, no vendor cost. We own the data. It's a dependency to keep updated, and its NestJS wrapper is community-maintained (Fastify support in beta). |
| B. Write sign-in ourselves | Full control, but weeks of security-sensitive code (OAuth, password hashing, reset tokens, TOTP) that libraries already do well. |
| C. Hosted login service (Clerk, WorkOS, Auth0) | Least code and SSO included, but needs a cloud account and a monthly cost, user data lives with a vendor, and it isn't local-first. |

**Chosen: A, Better Auth, for identity only.** The user picked the three sign-in methods. Using Better Auth for them is my call.

- **Better Auth owns:** users, linked sign-in accounts, sessions, verification tokens, two-factor and device-authorization state.
- **We own:** organizations, membership, roles, invitations, projects, apps, keys, tokens and the audit log, in our own tables with RLS.
- **Not used:** Better Auth's organization, API-key and device-authorization plugins. Tenancy, tokens and the CLI login flow are ours (anti-goal 5). The device flow is a small RFC 8628 subset in our own tables (§5.5), so a CLI token is never a Better Auth session.
- **Mounting (my call):** Better Auth mounts directly on the Fastify instance under `/api/auth/*`, following its official Fastify guide, rather than through the community NestJS package. That avoids the beta Fastify path. A NestJS guard reads the session or token for our own routes.
- **Version (my call):** pinned to the current stable release (the docs show 1.6 stable, 1.8 beta), never a beta.

### 4.2 Database access

| Option | Trade-off |
|---|---|
| **A. Drizzle ORM + drizzle-kit migrations** | Close to SQL. Can declare Postgres RLS policies in the schema. Supported by Better Auth's official adapter. Typed queries. |
| B. Prisma | Heavier runtime. RLS and per-transaction settings are awkward. |
| C. Kysely or raw `pg` (as in POC 4) | Very close to SQL, but no schema-driven migrations; we'd hand-write the whole migration story. |

**Chosen: A, Drizzle (my call).** RLS policies and the `SET LOCAL` per request are written as plain SQL in migrations where Drizzle's helpers don't reach.

### 4.3 Tenant isolation

| Option | Trade-off |
|---|---|
| **A. One database, `org_id` on every tenant table, RLS policies plus code checks** | Standard for multi-tenant SaaS; one schema to migrate. RLS needs care (connection role, transaction-scoped settings). |
| B. Schema or database per tenant | Strong isolation, but migrations multiply and it's operationally heavy for a two-person team. |
| C. Code checks only | Simplest; a single missing filter leaks data (threat T17). |

**Chosen: A** (the roadmap names Postgres RLS).

## 5. The design

### 5.1 Sign-in and accounts

**Methods:**
- **Google** (OpenID Connect, `email`/`profile` scopes)
- **GitHub** (OAuth, `read:user` + `user:email`; uses the account's verified primary email)
- **Email + password**

**Rules:**

- **Email verification:**
  - A password sign-up must click an emailed verification link before it can use any organization endpoint. The link expires in 24 hours and can be resent.
  - Google and GitHub sign-ins count as verified only when the provider says the email is verified.
- **Account linking:** if a signed-in user, or a new sign-in, presents a *verified* email that matches an existing user, the provider is linked to that user. An unverified email never links. A password sign-up whose email already belongs to an OAuth user gets "sign in with Google/GitHub, then add a password from settings", never a silent merge.
- **Pre-takeover guard (my call):** someone may sign up with a password using a victim's email and never verify it. If a *verified* Google or GitHub sign-in later matches that unverified user:
  - the sign-in is linked
  - the email becomes verified
  - the unverified password is **deleted**
  - every existing session of that user is revoked
  - a security event is recorded

  So the squatter's password stops working. Tests cover this path against the fake OAuth server.
- **Passwords:**
  - hashed with argon2id, never logged
  - 10 to 128 characters
  - sign-in attempts rate-limited per IP and per email: 5 per minute, then exponential back-off
- **Password reset:**
  - an emailed single-use link, expiring in 1 hour
  - the response is identical whether or not the email exists
  - all of that user's sessions are revoked on reset
- **Two-factor (optional, any user):**
  - TOTP from an authenticator app, with 10 single-use backup codes
  - the TOTP secret is encrypted at rest with the server key (`OTA_SECRET_KEY`)
  - once enabled, every sign-in method asks for the code
- **Sessions:**
  - an HTTP-only, `Secure` (outside local dev), `SameSite=Lax` cookie for the browser
  - 7 days, sliding
  - users can list and revoke their own sessions
- **Recent sign-in for sensitive actions (my call, threat T2):** these browser actions need a sign-in, including the two-factor code if enabled, within the last 15 minutes:
  - changing a member's role, removing a member, transferring ownership
  - creating a CI token
  - registering or retiring a key
  - enabling or disabling two-factor, changing a password

  Otherwise the API answers `403 reauth_required`, and the page sends the user through sign-in again. No new page is needed.
- **Secrets the auth library stores (my call):** anti-goal 3 covers them too.
  - Google and GitHub access and refresh tokens are **not kept**: we only need the identity at sign-in. If the library insists on storing them, they are encrypted with `OTA_SECRET_KEY`.
  - Session, verification and reset values are stored **hashed** where Better Auth supports it.
  - The plan's sign-in task verifies the pinned version's behaviour. Any value it can't hash is listed in the plan as an accepted exception, with its lifetime (minutes to days, single-use where applicable).
- **Email sending:** SMTP through `nodemailer`. Locally that's Mailpit, a mail catcher added to `infra/docker-compose.yml` with web UI port 8025 and SMTP port 1025; nothing leaves the Mac. A real provider is chosen at beta operations.

**Minimal auth pages** (in `dashboard/`, Next.js, unstyled beyond basic layout):
- sign in (three options)
- sign up
- verify email
- forgot / reset password
- enter two-factor code
- approve CLI login (shows the device code, Approve / Deny)
- accept invitation

The full dashboard comes in build 6.

### 5.2 Hierarchy

```
organization
 ├─ members (user + role)            invitations (email + role, pending)
 ├─ project  (e.g. "Shop")
 │   ├─ CI tokens (project-scoped)
 │   └─ app  (e.g. "Shop customer app": one Expo or React Native app, Android + iOS)
 │       ├─ public signing keys
 │       └─ environment  (development | staging | production)
 │           └─ channel  ("default", plus custom names)
 └─ audit log
```

- **Organization:**
  - name, unique `slug` (3–40 chars, lowercase letters, digits, hyphens)
  - created by a verified user, who becomes its **owner**
  - a user can belong to many organizations
  - a user who signs up without an invitation creates one by name (first-run screen; API `POST /v1/orgs`)
- **Project:** name and slug, unique within the organization. Groups the apps of one product.
- **App:**
  - name, slug (unique within the project)
  - `framework`: `expo` | `react-native`, which picks the adapter in later builds
  - platforms: `android`, `ios` (one or both)
  - creating an app creates its 3 environments, each with a `default` channel
- **Environment:** fixed to development, staging, production in the MVP. It is the unit that roles and CI tokens are scoped to.
- **Channel:**
  - a name unique within its environment, matching `^[a-z0-9][a-z0-9._-]{0,62}$`
  - what a device build points at (Expo's `expo-channel-name` header, or the RN engine's configured channel)
  - developers can add and remove channels in development and staging; production channels need admin or owner (my call: production is admin-only everywhere). `default` can't be removed
- **IDs:** public IDs are prefixed random strings (for example `org_…`, `prj_…`, `app_…`), so a pasted ID reveals its type. The database uses UUIDs internally.

### 5.3 Roles and permissions

Organization-level roles. The **developer / production** split is my call: anyone can publish to development or staging, but production is admin-only.

| Action | viewer | developer | admin | owner |
|---|:-:|:-:|:-:|:-:|
| Read org, projects, apps, environments, channels, keys, members, audit log | ✔ | ✔ | ✔ | ✔ |
| Create/rename projects and apps; add/remove channels in **development / staging** | | ✔ | ✔ | ✔ |
| Add/remove channels in **production** | | | ✔ | ✔ |
| Act on **development / staging** (later builds: publish, roll out, roll back) | | ✔ | ✔ | ✔ |
| Act on **production** | | | ✔ | ✔ |
| Register/retire app public keys | | | ✔ | ✔ |
| Create/revoke CI tokens | | | ✔ | ✔ |
| Invite members, change roles below admin, remove members | | | ✔ | ✔ |
| Make or remove admins; transfer ownership; rename the org | | | | ✔ |

- An organization always has at least one owner. The last owner can't leave or be demoted.
- Delete projects and apps: admin+, and only while they have no releases (releases arrive in build 2).
- Permissions live in one table in code (`server/src/authz/permissions.ts`). Every route declares the permission it needs, and a test checks that no route lacks one.

### 5.4 Invitations

- An admin or owner invites by email with a role (owner role excluded).
- An email is sent with a single-use link that expires in 7 days. Invitations can be listed, resent and revoked.
- **Accepting** requires a signed-in user whose verified email equals the invited email, compared case-insensitively. Any sign-in method works.
- Inviting an existing member is rejected.

### 5.5 Tokens

Two kinds, both bearer tokens.

| | Personal token (CLI) | CI token |
|---|---|---|
| Created by | `ota login`, approved in the browser (OAuth device authorization grant) | an admin or owner, through the API |
| Acts as | the user, with the user's role in each org | itself, within one project |
| Permissions | the user's | explicit: environments (any subset of dev/staging/production) × actions (`read`, `publish`; more added by later builds) |
| Expiry | 90 days, renewable by logging in again | required, 1–365 days |
| Revocation | user lists and revokes their own; signing out with `ota logout` revokes it | admin or owner revokes; revocation takes effect on the next request |

**Device flow (CLI login),** our own RFC 8628 subset:
1. The CLI calls `POST /v1/device/code` and gets:
   - a `device_code`
   - a short `user_code` (8 characters, no look-alike letters)
   - a verification URL
   - an interval of 5 seconds
   - an expiry of 10 minutes
2. The user opens the URL, signs in with any method, checks the code and approves or denies. Approving needs a browser session; a token can't approve.
3. The CLI polls `POST /v1/device/token`. Until approval it gets `authorization_pending`, then `slow_down` if it polls too fast, `access_denied` or `expired_token`. On approval it gets the `ota_pat_…` token exactly once.
4. Device and user codes are stored hashed, used once, and rate-limited.

**Token storage:**
- Format `ota_pat_<random>` and `ota_ci_<random>`, with 32 bytes of randomness.
- The full value is shown once.
- Stored as a SHA-256 hash, plus the first 8 characters for display.
- `last_used_at` is updated at most once a minute.

**Rules:**
- **What a personal token can do (my call):** anything the user's role allows on organizations, projects, apps, environments, channels and keys. That includes creating an organization, and registering or retiring keys (the CLI's `ota keys init` needs it). Publishing, rolling out and rolling back come in later builds, under the same role rules.
- **What it can't do,** which needs a browser session instead:
  - send, resend or revoke invitations
  - change roles, remove members, transfer ownership, rename the organization
  - create or revoke CI tokens
  - manage sessions, passwords, two-factor, or other personal tokens (it *can* revoke itself, `ota logout`)
  - approve a device login

  This limits what a stolen laptop token can do. The credential type (browser session, personal token, CI token) is the third dimension of the permissions matrix test.
- A CI token can never act outside its project or its listed environments, whatever role its creator had.

### 5.6 App public signing keys

- Each app has a list of public keys, each with:
  - `algorithm`: `ed25519` (our engine) or `rsa-v1_5-sha256` (Expo)
  - `key_id`: customer-chosen, unique within the app, default `main`
  - the public key (PEM; Expo also accepts a PEM certificate)
  - status: `active` | `retired`
  - created by, created at
- The server validates that the submitted value really is a public key of that algorithm. RSA keys must be at least 2048 bits. A **private** key is rejected with a clear error that is audit-logged, and is never stored or logged.
- **Retiring** marks a key no longer usable for new releases; it is kept for history. An app needs at least one active key per algorithm its framework uses before the release pipeline accepts releases (enforced in build 2).
- Key creation happens on the customer's machine (`ota keys init`, CLI build). The server only ever sees public halves.

### 5.7 Audit log

- One `audit_events` table. Each row records:
  - `org_id`
  - actor: user ID plus session, or token ID, kind and prefix
  - `action`, for example `member.role_changed`, `app.created`, `key.registered`, `ci_token.revoked`
  - target type and ID
  - `changes`: a before/after JSON of the changed fields only; never secrets
  - IP, user agent, request ID, timestamp
- Written in the **same transaction** as the change it records, so a change without an audit row can't commit.
- **Append-only at the database level:** the application's database role has `INSERT` and `SELECT` only on this table, with no `UPDATE` or `DELETE`. A test asserts both fail.
- Readable by all roles in that organization, newest first, filterable by action, actor, target and time. Cursor pagination, 50 per page, max 200.
- Sign-in events (sign-in, failed sign-in, two-factor enabled, password reset) are recorded too.
  - They are per user rather than per org, so they go to a `security_events` table the user can read for themselves.
  - When the user belongs to organizations, the event is also mirrored into each org's audit log.

### 5.8 Tenant isolation

**Wall 1: code.**
- Every org-scoped route resolves the organization from the URL (`/v1/orgs/:orgSlug/...`) and then checks the caller's membership or token scope. It returns **404, not 403,** for organizations the caller isn't in, so existence isn't revealed.
- A CI token's project fixes its organization. A CI token used on a URL for another organization or project gets 404.

**Lookups before the organization is known (my call).** A few paths must read access rows before `ota.org_id` can be set, or across organizations:
- finding a CI token by its hash
- listing my organizations
- resolving `:orgSlug` and checking my membership
- creating an organization
- accepting an invitation
- mirroring a security event into my organizations

They go through a short, fixed list of `SECURITY DEFINER` functions owned by `ota_owner`:
- `auth_resolve_ci_token(hash)`
- `auth_member_orgs(user_id)`
- `auth_resolve_membership(org_slug, user_id)`
- `auth_create_org(user_id, name, slug)`
- `auth_accept_invitation(token_hash, user_id, verified_email)`
- `audit_mirror_security_event(user_id, event)`

Each one:
- takes the minimum input and returns the minimum columns, never a whole table
- has `search_path` pinned
- is executable by `ota_app` only through `EXECUTE` grants

A guard test fails if any `SECURITY DEFINER` function exists outside this allowlist. Every other tenant read and write goes through RLS.

**Wall 2: Postgres RLS.**
- Every tenant table carries `org_id`, including child tables such as channels and keys (denormalized on purpose).
- RLS is `ENABLE`d and `FORCE`d with the policy `org_id = current_setting('ota.org_id')::uuid`, for all commands.
- The server connects as `ota_app`, a role that doesn't own the tables and has no `BYPASSRLS`. Migrations run as `ota_owner`.
- Each request that touches tenant data runs in one transaction that starts with `SET LOCAL ota.org_id = '<uuid>'`, set by the authorization layer after Wall 1. Without that setting, tenant queries return nothing; they don't error into a leak.
- Better Auth's tables (users, accounts, sessions, verification) are global, not tenant tables. Only the auth module and the "who am I" lookup read them.

**Isolation test suite** (required in CI):
- Two organizations, each with one user of every role and one CI token.
- For every org-scoped route, the other org's credentials get 404 and no row changes.
- Wrong-project and wrong-environment CI tokens get 404 or 403 as appropriate.
- Direct SQL as `ota_app`:
  - with `ota.org_id` set to org A, org B's rows aren't visible and inserts with org B's ID fail
  - with no setting, no rows are visible
- A guard test fails if a new table in the schema has an `org_id` column without RLS enabled and forced, or if a `SECURITY DEFINER` function exists outside the allowlist.
- Each allowlisted function is tested with another organization's or user's input, and must return nothing.

### 5.9 API shape

- REST + JSON under `/v1`. Auth routes under `/api/auth/*` (Better Auth).
- Errors use one shape: `{ "error": { "code": "not_found", "message": "…" } }`. Codes include `unauthenticated`, `forbidden`, `not_found`, `conflict`, `validation_failed` (with a field list), `rate_limited`.
- Input validated with `zod` at the edge. Unknown fields are rejected.
- Main routes:
  - **Session and organizations:** `GET /v1/me`; `POST /v1/orgs`; `GET /v1/orgs`
  - **Members and invitations:** `GET|PATCH|DELETE /v1/orgs/:org/members/:userId`; `POST|GET|DELETE /v1/orgs/:org/invitations`; `POST /v1/invitations/:token/accept`
  - **Projects and apps:** `POST|GET /v1/orgs/:org/projects`; `…/projects/:project/apps`; `…/apps/:app`
  - **Under an app:** `…/apps/:app/environments`; `…/environments/:env/channels`; `…/apps/:app/keys`
  - **Tokens:** `POST|GET|DELETE /v1/orgs/:org/projects/:project/ci-tokens`; `GET|DELETE /v1/me/tokens`
  - **CLI login:** `POST /v1/device/code`; `POST /v1/device/token`; `POST /v1/device/approve`, a browser session only
  - **Logs:** `GET /v1/orgs/:org/audit-events`; `GET /v1/me/security-events`
- An OpenAPI document is generated from the route schemas and served at `/v1/openapi.json`, so the CLI and dashboard builds have a contract.

### 5.10 Configuration

| Variable | Purpose | Local default |
|---|---|---|
| `DATABASE_URL` | app role `ota_app` | from `infra/.env` |
| `DATABASE_OWNER_URL` | migrations role `ota_owner` | from `infra/.env` |
| `OTA_SECRET_KEY` | session signing and two-factor secret encryption; 32+ bytes | generated into the git-ignored `infra/.env` by a setup script |
| `OTA_PUBLIC_URL` | base for email links and OAuth callbacks | `http://localhost:4000` |
| `OTA_DASHBOARD_URL` | where auth pages live | `http://localhost:3000` |
| `SMTP_URL` | email | `smtp://localhost:1025` (Mailpit) |
| `GOOGLE_CLIENT_ID` / `_SECRET` | Google sign-in | unset; the option is hidden until set |
| `GITHUB_CLIENT_ID` / `_SECRET` | GitHub sign-in | unset; the option is hidden until set |

The server refuses to start if `OTA_SECRET_KEY` is missing or short, or if the app role can bypass RLS (it checks `rolbypassrls` at startup).

### 5.11 Testing

- **Test-first** for every behaviour, against real Postgres (and Mailpit for emails) in Docker, locally and in CI.
- **OAuth:** Google and GitHub are replaced in tests by a local fake OAuth/OIDC server, so the real callback, linking and verified-email logic run end to end. The tests cover a provider saying an email is *unverified*.
- **The isolation suite (§5.8)** and a **permissions matrix test** (every route × every role, expected status from the table in §5.3).
- **Email flows:** verification, reset and invitation are tested by reading the message from Mailpit's API and following the link.
- **Rate limits** and **audit append-only** have dedicated tests.

## 6. What's left to the builder

- File layout inside `server/src/` (modules per area), within NestJS conventions.
- Exact Drizzle schema column types and index choices beyond the rules above.
- How the auth pages look (functional and plain).
- Exact OpenAPI generation library.
- Exact Better Auth configuration calls, as long as the rules in §5.1 hold.

## 6a. Builder-check answers (2026-12-25)

All six questions were settled as my calls and are written into the sections above:
1. Pre-org lookups through allowlisted `SECURITY DEFINER` functions; the URL names an org, the credential proves it (§2 goal 8, §5.8).
2. Pre-takeover guard: link, verify, delete the unverified password, revoke sessions (§5.1).
3. The library's secrets fall under anti-goal 3: no OAuth tokens kept, values hashed where supported, exceptions listed by the plan's sign-in task. Personal tokens and the device flow are ours (§4.1, §5.1, §5.5).
4. Production channels are admin+ (§5.2, §5.3).
5. The personal-token allow and deny lists (§5.5).
6. Recent sign-in within 15 minutes for sensitive browser actions (§5.1).

## 7. Open questions for later builds (not blocking this one)

- **Per-project roles,** for agencies that work on one client's project only.
- **OIDC federation for CI tokens** (GitHub Actions), replacing stored CI secrets.
- **Requiring two-factor** for owners and admins.
- **Organization and user deletion** (data retention, GDPR, India's DPDP Act), before the public launch.
