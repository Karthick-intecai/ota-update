# Phase 2.1 Backend Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Production backend core in `server/`: three sign-in methods, organizations → projects → apps → environments → channels, four roles, invitations, CLI and CI tokens, public signing keys, an append-only audit log, and two-wall tenant isolation. Minimal auth pages go in `dashboard/`.

**Architecture:**
- NestJS on Fastify. Better Auth is mounted on the Fastify instance at `/api/auth/*` for identity only.
- Everything else is ours: Drizzle tables in Postgres with forced row-level security keyed on `ota.org_id`. It is set per request transaction (`SET LOCAL`) after a code-level membership check.
- A short allowlist of `SECURITY DEFINER` functions does the few lookups that happen before an org is known.
- Every change writes an audit row in the same transaction.

**Tech Stack:**
- Node 24, TypeScript, NestJS (`@nestjs/*` ^12.7.4, already in `server/package.json`), Fastify
- Better Auth (latest **stable**, pinned exactly), Drizzle ORM + drizzle-kit, `pg`
- zod, `@node-rs/argon2`, nodemailer, Vitest, undici `MockAgent`
- Postgres 17, Mailpit; Next.js 16 for the pages

**Spec:** `docs/superpowers/specs/2026-12-25-phase-2-backend-core-design.md`

## Global Constraints

- Production code: every behaviour is written test-first. Tests run against real Postgres and Mailpit in Docker, locally and in CI. No skipped tests.
- Roles: `owner`, `admin`, `developer`, `viewer`. Environments: `development`, `staging`, `production` only.
- Org/project/app slug: `^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$` (3–40 chars, no leading or trailing hyphen). Reserved slugs: `api`, `v1`, `new`, `settings`, `admin`, `auth`, `me`, `orgs`.
- Channel name: `^[a-z0-9][a-z0-9._-]{0,62}$`. `default` can't be removed.
- Passwords: 10–128 chars, argon2id (memoryCost 19456 KiB, timeCost 2, parallelism 1).
- Sign-in rate limit: 5 failures per minute per IP and per email. Then lockout starts at 1 min and doubles each time, up to 15 min. A success clears the email key.
- Email verification link: 24 h. Password reset link: 1 h, single-use, revokes all sessions. Invitation: 7 days, single-use.
- Session cookie: HTTP-only, `SameSite=Lax`, `Secure` unless `OTA_PUBLIC_URL` is `http://localhost…`, 7 days sliding. Fresh sign-in window for sensitive actions: **15 minutes**.
- Personal token `ota_pat_<base62 43>`, 90 days. CI token `ota_ci_<base62 43>`, expiry required, 1–365 days. Stored as a SHA-256 hex hash plus the first 8 chars of the full token. `last_used_at` is written at most once a minute.
- Device flow:
  - `user_code` is 8 chars from `BCDFGHJKLMNPQRSTVWXZ23456789`, displayed `XXXX-XXXX`
  - interval 5 s, expiry 10 min
  - codes are stored hashed and used once
- Public IDs: `<prefix>_<26 lowercase base32 chars>`. Prefixes: `org prj app env chn key cit pat inv dev`. Users keep Better Auth's ID.
- Error body: `{ "error": { "code": string, "message": string, "fields"?: { path: string, message: string }[] } }`.
  - Codes: `unauthenticated` 401, `forbidden` 403, `email_unverified` 403, `reauth_required` 403, `not_found` 404, `conflict` 409, `validation_failed` 422 (key-specific 422 codes in Task 10), `rate_limited` 429.
  - A foreign organization is **404**, never 403.
- Cursor pagination: default 50, max 200.
- Secrets never stored readable or logged: passwords, token values, codes, TOTP secrets in plain form, OAuth provider tokens, private keys.
- DB roles:
  - `ota_owner` owns schema and objects and runs migrations
  - `ota_app` is what the server uses: no `BYPASSRLS`, not the owner
  - on `audit_events` and `security_events`, `ota_app` has `INSERT`/`SELECT` only
- Env vars (spec §5.10): `DATABASE_URL`, `DATABASE_OWNER_URL`, `OTA_SECRET_KEY` (≥32 bytes, base64 or hex), `OTA_PUBLIC_URL` (default `http://localhost:4000`), `OTA_DASHBOARD_URL` (default `http://localhost:3000`), `SMTP_URL` (default `smtp://localhost:1025`), `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`. Added by the Task 4 review: `OTA_TRUST_PROXY` (default none), the comma-separated IPs/CIDRs (or `loopback`, `linklocal`, `uniquelocal`) of reverse proxies whose `X-Forwarded-For` is believed. Every per-IP rate limit keys on Fastify's `request.ip`, which honours it. Fastify 5.12 ignores a numeric hop count (it fails closed), so proxies are named by address.
- Don't touch `poc/`, `cli/`, `sdk/`, or other projects' Docker containers.

## Review Focus

1. **Two owners demote each other at the same moment:** the org must keep at least one owner; one request gets `409 conflict`. Tested in Task 8.
2. **Email case and spacing** (`" User@Example.COM "`): sign-up, sign-in, linking and invitation matching treat it as `user@example.com`, so no duplicate accounts and no missed invitation. Tested in Tasks 4 and 8.
3. **Two requests create the same slug at once, or a reserved slug:** one gets `409`, a reserved slug gets `422`, never a 500. Tested in Tasks 8 and 9.
4. **A token revoked or expired between two requests:** the very next request is `401`, with no grace period from caching. Tested in Task 11.
5. **An invitation that was revoked, already accepted, expired, or sent to someone who is now a member:** accepting gives `404` (revoked, expired, unknown) or `409` (already a member), and nothing changes. Tested in Task 8.

---

### Task 1: Infrastructure, configuration and database roles

**Files:**
- Modify: `infra/docker-compose.yml`, `infra/.env.example`, `infra/check.sh`, `infra/test-compose.sh`, `.github/workflows/ci.yml`, `server/package.json`
- Create: `scripts/setup-env.sh`, `server/src/config.ts`, `server/src/db/setup-roles.ts`, `server/test/config.test.ts`, `server/test/db-roles.test.ts`, `server/test/helpers/env.ts`

**Interfaces:**
- Produces:
  - `interface Config { databaseUrl: string; databaseOwnerUrl: string; secretKey: Buffer; publicUrl: string; dashboardUrl: string; smtpUrl: string; google?: { clientId: string; clientSecret: string }; github?: { clientId: string; clientSecret: string }; secureCookies: boolean }`
  - `loadConfig(env?: NodeJS.ProcessEnv): Config`, which throws `ConfigError`
  - `class ConfigError extends Error`
  - `assertAppRoleIsSafe(databaseUrl: string): Promise<void>`, which throws `ConfigError` if the role has `rolbypassrls`, is a superuser, or owns any table in schema `public`
  - script `pnpm --filter @ota/server db:setup`, which runs `setup-roles.ts` as the compose superuser (`postgres://ota:ota@localhost:${OTA_PG_PORT}/ota`). It creates the `ota_owner` and `ota_app` login roles (passwords from env, idempotent) and grants `ota_owner` CREATE on schema `public`.
  - test helper `testEnv(): NodeJS.ProcessEnv` with local defaults for both roles

- [ ] **Step 1: Write the failing tests**
  - `config.test.ts`:
    - `loadConfig` throws `ConfigError` mentioning `OTA_SECRET_KEY` when it's missing or under 32 bytes
    - it accepts 32-byte base64 and 64-char hex
    - Google is `undefined` unless both id and secret are set (same for GitHub)
    - `secureCookies` is false for `http://localhost:4000` and true for `https://ota.example`
  - `db-roles.test.ts`, after `db:setup`:
    - connecting as `ota_app` works
    - `assertAppRoleIsSafe(appUrl)` resolves
    - `assertAppRoleIsSafe(superuserUrl)` rejects with `ConfigError`
- [ ] **Step 2: Run them and watch them fail.** Run: `pnpm --filter @ota/server test -- config db-roles`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement**
  - `config.ts` with zod, plus `setup-roles.ts`.
  - Compose: add service `mail`, image `axllent/mailpit` pinned to a version tag, ports `127.0.0.1:${OTA_MAIL_SMTP_PORT:-1025}:1025` and `127.0.0.1:${OTA_MAIL_UI_PORT:-8025}:8025`, with a healthcheck. Add it to `check.sh` `SERVICES`, and to `test-compose.sh` if it lists services.
  - `.env.example`: `OTA_MAIL_SMTP_PORT`, `OTA_MAIL_UI_PORT`, `OTA_OWNER_PASSWORD`, `OTA_APP_PASSWORD`, `OTA_SECRET_KEY=`.
  - `scripts/setup-env.sh`: copies `.env.example` to `infra/.env` if missing, and fills `OTA_SECRET_KEY` with `openssl rand -base64 32` when empty. It never overwrites an existing value.
  - CI: run `bash scripts/setup-env.sh` and `pnpm --filter @ota/server db:setup` after "Check infrastructure health".
- [ ] **Step 4: Run the tests until they pass.** Expected: PASS. Also run `bash infra/test-compose.sh && bash infra/check.sh`. Expected: `✓ mail healthy`.
- [ ] **Step 5: Commit** `feat(server): config, local mail, database roles`

### Task 2: Schema, migrations, RLS and grants

**Files:**
- Create:
  - `server/drizzle.config.ts`
  - `server/src/db/schema/{auth.ts,tenancy.ts,tokens.ts,audit.ts,index.ts}`
  - `server/drizzle/*` (generated, plus one custom migration `rls_and_grants.sql`)
  - `server/src/db/client.ts`, `server/src/ids.ts`
  - `server/test/helpers/db.ts`, `server/test/db-guard.test.ts`, `server/test/db-rls.test.ts`, `server/test/ids.test.ts`
- Modify: `server/package.json` (scripts `db:generate`, `db:migrate` as `ota_owner`)

**Interfaces:**
- Produces:
  - `newPublicId(prefix: 'org'|'prj'|'app'|'env'|'chn'|'key'|'cit'|'pat'|'inv'|'dev'): string`
  - `createDb(url: string): { db: Db; pool: Pool }`, where `type Db = NodePgDatabase<typeof schema>`
  - `withTenant<T>(db: Db, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>`: one transaction that first runs `select set_config('ota.org_id', $1, true)`
  - `withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T>` for non-tenant writes
  - test helpers `resetDb()`, which truncates all tables as `ota_owner`, and `ownerDb()`, `appDb()`
- **Tables** (all IDs `uuid` PK; `public_id text unique` where a prefix exists):
  - Better Auth core tables in `auth.ts`, from the pinned version's schema generator: `user`, `session`, `account`, `verification`, and `two_factor` from its plugin. Global, so no RLS.
  - `organizations(id, public_id, slug unique, name, created_at)`. Tenant table: has `org_id` equal to `id`, written as a generated column `org_id uuid generated always as (id) stored`, so the RLS rule is uniform.
  - `memberships(org_id, user_id, role, created_at)`, PK `(org_id, user_id)`
  - `invitations(id, public_id, org_id, email, role, token_hash unique, invited_by, expires_at, accepted_at, revoked_at, created_at)`
  - `projects(id, public_id, org_id, slug, name, created_at)`, unique `(org_id, slug)`
  - `apps(id, public_id, org_id, project_id, slug, name, framework, platforms text[], created_at)`, unique `(project_id, slug)`
  - `environments(id, public_id, org_id, app_id, name)`, unique `(app_id, name)`
  - `channels(id, public_id, org_id, environment_id, name, created_at)`, unique `(environment_id, name)`
  - `app_keys(id, public_id, org_id, app_id, algorithm, key_id, public_key_pem, status, created_by, created_at, retired_at)`, unique `(app_id, key_id)`
  - `ci_tokens(id, public_id, org_id, project_id, name, token_hash unique, token_prefix, scopes jsonb, created_by, expires_at, revoked_at, last_used_at, created_at)`
  - `audit_events(id, org_id, actor jsonb, action, target_type, target_id, changes jsonb, ip, user_agent, request_id, created_at)`
  - `personal_tokens(id, public_id, user_id, name, token_hash unique, token_prefix, expires_at, revoked_at, last_used_at, created_at)`. Global, user-scoped.
  - `device_codes(id, public_id, device_code_hash unique, user_code_hash unique, status, user_id, expires_at, last_polled_at, created_at)`. Global.
  - `security_events(id, user_id, action, ip, user_agent, details jsonb, created_at)`. Global.
  - `rate_limit_hits(key text PK, failures int, window_start timestamptz, locked_until timestamptz, lockouts int)`. Global.
- **`rls_and_grants.sql`:**
  - For every table with an `org_id` column: `ENABLE` and `FORCE ROW LEVEL SECURITY`, plus a policy `tenant_isolation` FOR ALL USING / WITH CHECK `org_id = nullif(current_setting('ota.org_id', true), '')::uuid`.
  - Grants to `ota_app`: `SELECT, INSERT, UPDATE, DELETE` on all tables except `INSERT, SELECT` only on `audit_events` and `security_events`. USAGE on sequences.

- [ ] **Step 1: Write the failing tests**
  - `ids.test.ts`: the format `^org_[a-z2-7]{26}$`, and 1000 IDs are unique.
  - `db-guard.test.ts`:
    - querying `information_schema.columns` and `pg_class` as owner: every table with an `org_id` column has `relrowsecurity` and `relforcerowsecurity` true
    - `ota_app` is not the owner of any table
  - `db-rls.test.ts`, seeding two orgs A and B with a project each as owner:
    - `withTenant(appDb, A)` sees A's project and not B's
    - inserting a project with `org_id = B` inside `withTenant(A)` throws (RLS WITH CHECK)
    - with no setting, `select count(*) from projects` as `ota_app` is 0
    - `update`/`delete` on `audit_events` as `ota_app` throw a permission error
- [ ] **Step 2: Run and watch them fail.** Run: `pnpm --filter @ota/server test -- ids db-guard db-rls`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema, `drizzle-kit generate`, the custom migration and `client.ts`. `db:migrate` runs with `DATABASE_OWNER_URL`. The Vitest `globalSetup` (create `server/test/global-setup.ts`) runs migrations once.
- [ ] **Step 4: Run until they pass, then run the whole server suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): schema with forced row-level security and audit grants`

### Task 3: Lookups before the org is known (SECURITY DEFINER allowlist)

**Files:**
- Create: `server/drizzle/<n>_definer_functions.sql` (custom), `server/src/db/definer.ts`, `server/test/db-definer.test.ts`
- Modify: `server/test/db-guard.test.ts`

**Interfaces:**
- SQL functions, each `SECURITY DEFINER`, `SET search_path = public, pg_temp`, owned by `ota_owner`, with `REVOKE ALL … FROM PUBLIC` and `GRANT EXECUTE … TO ota_app`:
  - `auth_resolve_ci_token(p_hash text)` returns `(token_id uuid, org_id uuid, project_id uuid, scopes jsonb, expires_at timestamptz, revoked_at timestamptz)`
  - `auth_member_orgs(p_user_id text)` returns `(org_id uuid, public_id text, slug text, name text, role text)`
  - `auth_resolve_membership(p_org_slug text, p_user_id text)` returns `(org_id uuid, role text)`. Zero rows when not a member.
  - `auth_create_org(p_user_id text, p_name text, p_slug text)` returns `(org_id uuid, public_id text)`. It inserts the org and an owner membership. A duplicate slug raises `unique_violation`.
  - `auth_accept_invitation(p_token_hash text, p_user_id text, p_verified_email text)` returns `(org_id uuid, role text, outcome text)`, where outcome is `accepted|not_found|already_member`. It requires the email to match `lower(trim())`, and the invitation not to be expired, revoked or accepted.
  - `audit_mirror_security_event(p_user_id text, p_action text, p_details jsonb)` returns `int`: it inserts one `audit_events` row per membership of the user and returns the count.
- TS wrappers in `definer.ts` with the same names in camelCase, returning `null`, an array or a typed object.
- **Getting past FORCE RLS (ruling from the Task 2 review).** `ota_owner` is `NOBYPASSRLS` and every tenant table forces `tenant_isolation`, so a function owned by `ota_owner` sees no tenant row until `ota.org_id` is set. Most of these lookups are keyed on something else (a token hash, a slug, a user across orgs, an invitation hash), so setting the org id first is impossible. The way through:
  - The definer migration adds **extra policies only `TO ota_owner`**, only `FOR SELECT` or `FOR INSERT`, and only on the tables the six functions need (for example `organizations`, `memberships`, `invitations`, `ci_tokens` for SELECT; `organizations`, `memberships`, `audit_events` for INSERT). Name them `definer_select` / `definer_insert`. `ota_app` is not a member of `ota_owner`, so they never apply to the server's own queries.
  - Any other write (for example `invitations.accepted_at` in `auth_accept_invitation`) runs under `tenant_isolation`: the function first reads the row through its owner policy, then calls `set_config('ota.org_id', <that row's org_id>, true)`. A function that calls `set_config` declares `SET ota.org_id = ''` in its definition, so Postgres restores the caller's value when it returns and the setting never leaks into the caller's transaction.
  - Each function still filters by its own arguments (hash, slug **and** user, user, invitation hash **and** verified email): the owner policy only lets the function see rows, it never decides which rows are returned.
  - Not allowed: any bypass switch that `ota_app` could set itself (a setting such as `current_setting('ota.bypass')` in a policy), changing `tenant_isolation`, a policy for `ota_app` or `PUBLIC`, or owner policies for UPDATE/DELETE/ALL. A dedicated `BYPASSRLS` role is out too, because the spec says the functions are owned by `ota_owner`.
  - Already enforced by Task 2's `db-guard.test.ts`: `tenant_isolation` is exactly the spec's expression, for every role and all commands; every other policy on a tenant table is SELECT or INSERT `TO ota_owner` only; `ota_app` is not a member of `ota_owner`. `assertAppRoleIsSafe` also refuses a server role that is a member of the table owner.

- [ ] **Step 1: Write the failing tests** in `db-definer.test.ts`, with two orgs, users u1 (A owner) and u2 (B developer):
  - `resolveMembership(appDb, 'org-b', u1)` is `null`; `resolveMembership(appDb, 'org-a', u1)` is `{role:'owner'}`
  - `memberOrgs(appDb, u1)` returns only A
  - `resolveCiToken` with an unknown hash is `null`
  - `acceptInvitation` with a wrong email gives `not_found`; with a matching email that is already a member, `already_member`
  - `createOrg` with an existing slug throws a unique violation
  - `auditMirrorSecurityEvent` writes exactly one row per membership
  - each function, given another org's or user's input, returns nothing (spec §5.8)
  - after calling each function inside `withTenant(appDb, A)`, `current_setting('ota.org_id')` is still A, and with no setting `ota_app` still counts 0 rows in every tenant table (the owner policies don't reach it)

  In `db-guard.test.ts`: a query on `pg_proc where prosecdef` returns exactly the six names above. The existing policy tests stay green with the new `definer_*` policies.
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL, functions missing.
- [ ] **Step 3: Implement** the migration and the wrappers.
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): allowlisted pre-tenant lookup functions`

### Task 4: Email + password identity (Better Auth), mail, rate limit, /v1/me

**Files:**
- Create:
  - `server/src/auth/auth.ts`, `server/src/auth/mount.ts`, `server/src/auth/password.ts`, `server/src/auth/rate-limit.ts`, `server/src/auth/email.ts`
  - `server/src/mail/mailer.ts`, `server/src/me/me.controller.ts`
  - `server/test/helpers/{app.ts,mailpit.ts,users.ts}`, `server/test/auth-password.test.ts`, `server/test/rate-limit.test.ts`
  - `server/docs/auth-secrets.md`
- Modify: `server/src/main.ts` (`createApp(config?: Config)` loads config, runs `assertAppRoleIsSafe`, mounts auth), `server/src/app.module.ts`, `server/test/health.test.ts` (health stays liveness-only and works without a database)

**Interfaces:**
- Produces:
  - `createAuth(config: Config, db: Db, mailer: Mailer): Auth`
  - `mountAuth(fastify: FastifyInstance, auth: Auth): void`: a catch-all on `/api/auth/*` per Better Auth's official Fastify guide; CORS with credentials for `config.dashboardUrl`
  - `normalizeEmail(raw: string): string` (trim and lowercase)
  - `hashPassword` / `verifyPassword` (argon2id, Global Constraints params) wired into Better Auth's `emailAndPassword.password`
  - `class SignInLimiter { check(ip: string, email: string): Promise<{allowed: boolean; retryAfterSec?: number}>; fail(ip, email): Promise<void>; release(ip, email): Promise<void>; succeed(email): Promise<void> }` backed by `rate_limit_hits`, applied as a Fastify `preHandler` on `POST /api/auth/sign-in/email`. `check` atomically **reserves** an attempt on both keys under a row lock and refuses when a key is locked or its failures plus attempts in flight reach 5, so parallel requests can't get past the limit; `fail` confirms a reservation as a failure (401), `release` gives it back (any other answer). A `200` with `twoFactorRedirect` is not a success (added by the Task 4 review)
  - `interface Mailer { send(m: { to: string; subject: string; text: string }): Promise<void> }`
  - `GET /v1/me` → `{ user: { id, email, name, emailVerified, twoFactorEnabled }, orgs: { slug, name, role }[] }`, requiring a session
  - test helpers:
    - `startTestApp(env?): Promise<{ app, url, config, close }>`, listening on a random port so cookies and redirects are real
    - `mailpit.latestTo(email): Promise<{ subject, text }>`
    - `mailpit.linkIn(text, pathPrefix): string`
    - `signUpVerified(t, email, password = 'correct-horse-battery'): Promise<{ cookie: string; userId: string }>`

- [ ] **Step 1: Write the failing tests** in `auth-password.test.ts`:
  - sign-up sends a verification email (`latestTo`), and before verifying, `GET /v1/me` is `403 forbidden`, code `email_unverified`
  - following the link verifies the email, and `/v1/me` is 200
  - sign-up with `" User@Example.COM "` then sign-in with `user@example.com` works, and there's one row in `user`
  - a 9-char password is 422
  - forgot-password returns the same status and body for an existing and an unknown email; the reset link sets a new password; the old session cookie gets 401 afterwards; reusing the link fails
  - the `user`/`account` row stores no plaintext password (column value starts with `$argon2id$`)

  In `rate-limit.test.ts`:
  - 5 wrong passwords, then the 6th attempt (even correct) is `429` with `retry-after` ≥ 60
  - after the lockout, a correct sign-in clears the email key

  Also record Better Auth's storage of session, verification and OAuth-token values in `server/docs/auth-secrets.md`. Each entry is hashed / encrypted / not stored, or an accepted exception with its lifetime. The OAuth entries are all three `account` columns: `access_token`, `refresh_token` **and `id_token`** (the Google ID token is a signed identity JWT). All three are **not stored** (Task 5 nulls them in a database hook), and `account.storeAccountCookie` stays off so they don't land in a cookie either. A test asserts: no row in `verification` contains the raw token from the emailed link, if the pinned version supports hashing it. Otherwise the doc lists that exception, and the test asserts the row is deleted after use.
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Better Auth options: `emailAndPassword` with `requireEmailVerification: true`, `minPasswordLength: 10`, `maxPasswordLength: 128`; `emailVerification` with `sendOnSignUp`, expiry 86400; reset expiry 3600, `revokeSessionsOnPasswordReset: true`.
  - Session `expiresIn` 7 days, `updateAge` 1 day, `freshAge` 900.
  - `advanced.cookies` secure per `config.secureCookies`. `trustedOrigins: [config.dashboardUrl]`. `secret` from `config.secretKey`.
  - The email-unverified 403 is enforced by our session guard (Task 7 reuses it).
  - Mail goes through nodemailer to `config.smtpUrl`.
- [ ] **Step 4: Run until they pass, plus the whole server suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): email and password sign-in with verification, reset and rate limit`

### Task 5: Google and GitHub sign-in, safe linking, pre-takeover guard

**Files:**
- Create: `server/test/helpers/fake-providers.ts`, `server/test/auth-oauth.test.ts`
- Modify: `server/src/auth/auth.ts`

**Interfaces:**
- Produces:
  - `fakeProviders(): { setNextUser(p: 'google'|'github', u: { sub: string; email: string; emailVerified: boolean; name: string }): void; close(): void }`
    - Uses undici `MockAgent` + `setGlobalDispatcher` to intercept the token, user-info and JWKS endpoints the pinned Better Auth version actually calls. Discover them in this step and list them in a comment.
    - Google ID tokens are signed with a test RSA key served from the intercepted JWKS.
  - test helper `oauthSignIn(t, provider): Promise<{ cookie: string; userId: string; status: number }>`. It drives the real `/api/auth/sign-in/social` → callback flow with the `state` cookie.
  - `GET /v1/auth/providers` (public) → `{ google: boolean, github: boolean, emailPassword: true }`, used by the sign-in page

- [ ] **Step 1: Write the failing tests** in `auth-oauth.test.ts`:
  - Google, verified `new@x.com`: user created, email verified, `/v1/me` 200
  - GitHub, verified, same email as an existing **verified** password user: linked; one user, two accounts
  - Google, **unverified** email matching an existing user: not linked; sign-in fails with an error redirect, and the user still has one account
  - **pre-takeover:** a password sign-up for `victim@x.com` that is never verified, then a Google sign-in with verified `victim@x.com`:
    - linked and verified
    - the password credential is gone (sign-in with that password fails)
    - every earlier session is revoked
    - a `security_events` row `account.unverified_password_removed`
  - with `GOOGLE_CLIENT_ID` unset, `/v1/auth/providers` says `google:false`, and the Google sign-in route is 404
  - after Google and GitHub sign-in and linking, every `account` row has `access_token`, `refresh_token` and `id_token` null. In particular no column holds the fake provider's access token, refresh token or the signed Google ID token (the JWT the fake served)
  - OAuth `state` and PKCE verifier (confirms the accepted exception in `server/docs/auth-secrets.md`): after `/api/auth/sign-in/social` and before the callback, the `verification` row for the flow exists, but no `verification` row's `identifier` or `value` contains the raw `state` from the authorization redirect URL (the identifier is hashed by `storeIdentifier: 'hashed'`); after the callback that row is gone, and replaying the same callback URL fails with an error redirect
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `socialProviders` are configured only when credentials exist.
  - Account linking is enabled for `google` and `github`, and only when the provider reports the email verified. Use Better Auth's hooks if its default linking differs.
  - The pre-takeover guard is a database hook on account linking: it deletes the `credential` account, revokes sessions and writes the security event.
  - Don't store OAuth tokens, per `server/docs/auth-secrets.md`. `account.encryptOAuthTokens: true` is **not enough**: in better-auth 1.7.32 it encrypts only the access and refresh tokens, and `oauth2/link-account.mjs` writes `idToken` as-is on every path. Instead add `databaseHooks.account.create.before` and `databaseHooks.account.update.before` hooks that return `{ data: { accessToken: null, refreshToken: null, idToken: null } }` (Better Auth merges `data` over the row it writes). The spec says they aren't needed after sign-in. Keep `account.storeAccountCookie` off.
  - Update `server/docs/auth-secrets.md`: mark the `state` / PKCE verifier entry confirmed (drop "for Task 5 to confirm") and name its test, or correct the entry if the pinned version behaves differently.
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): google and github sign-in with verified-only linking`

### Task 6: Two-factor, recent sign-in, security events

**Files:**
- Create: `server/src/auth/fresh.ts`, `server/src/security/security-events.ts`, `server/src/me/security.controller.ts`, `server/test/auth-2fa.test.ts`
- Modify: `server/src/auth/auth.ts`

**Interfaces:**
- Produces:
  - `isFresh(session: { createdAt: Date }, now?: Date): boolean`, meaning created within 900 s
  - `recordSecurityEvent(db: Db, e: { userId: string; action: SecurityAction; ip?: string; userAgent?: string; details?: object }): Promise<void>`, which also calls `auditMirrorSecurityEvent`
  - `type SecurityAction = 'signin.succeeded'|'signin.failed'|'password.reset'|'password.changed'|'two_factor.enabled'|'two_factor.disabled'|'account.linked'|'account.unverified_password_removed'|'session.revoked'`
  - `GET /v1/me/security-events` (`session.manage`, newest first, cursor pagination)
  - `GET /v1/me/sessions`, `DELETE /v1/me/sessions/:id` (`session.manage`)

- [ ] **Step 1: Write the failing tests** in `auth-2fa.test.ts`:
  - enabling TOTP with a fresh session returns a secret URI and 10 backup codes
  - with a 16-minute-old session (fake clock) it's `403 reauth_required`
  - after enabling, password sign-in asks for a code; a wrong code is rejected; a correct TOTP (computed from the secret) succeeds
  - a backup code works once
  - the `two_factor` row's secret is not the base32 secret in plain form
  - the `two_factor` row's `backup_codes` contains none of the 10 backup codes returned when enabling (they are encrypted: 1.7.32 defaults to `storeBackupCodes: 'encrypted'`)
  - rate limit and two-factor (added by the Task 4 review; Better Auth's twoFactor plugin answers a right password with `200 { twoFactorRedirect: true }` and no session):
    - a sign-in only counts as a success once it is complete: 4 wrong passwords, then the right password (`200 twoFactorRedirect`), then one more wrong password, and the next attempt is `429`. The email key is cleared only by a completed sign-in: a `verify-totp` or `verify-backup-code` that succeeds
    - `POST /api/auth/two-factor/verify-totp` and `/verify-backup-code` are limited like password sign-in: 5 wrong codes, then the 6th (even correct) is `429` with `retry-after` ≥ 60; wrong codes count against the IP key and the email key of the user whose sign-in is pending
  - sign-in success and failure each write a `security_events` row, mirrored into each of the user's orgs as `audit_events` with action `security.<action>`
  - the user can list and revoke their sessions; a revoked session cookie gets 401
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement** with Better Auth's `twoFactor` plugin (TOTP, 10 backup codes, secret encrypted with `config.secretKey`), plus the event hooks.
  - Extend `applySignInLimiter` (`server/src/auth/rate-limit.ts`) to the two-factor verify routes: reserve in the `preHandler` with the user's email, found from the pending two-factor sign-in (the signed two-factor cookie Better Auth sets and its `verification` row), confirm a failure on `401`, release otherwise, and call `succeed` on a verify `200`. Better Auth's own two-factor limit (3 per 10 s, in memory, production only) does not replace it: it isn't shared between instances and doesn't run under test.
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): two-factor, fresh-sign-in rule and security events`

### Task 7: Credentials, permissions and the request pipeline

**Files:**
- Create:
  - `server/src/authz/{principal.ts,permissions.ts,requires.decorator.ts,authz.guard.ts,tenant.ts}`
  - `server/src/http/{api-error.ts,error.filter.ts,zod.pipe.ts,request-context.ts}`
  - `server/src/audit/audit.ts`
  - `server/test/permissions.test.ts`, `server/test/pipeline.test.ts`

**Interfaces:**
- Produces:
  - `type Role = 'owner'|'admin'|'developer'|'viewer'`; `type EnvName = 'development'|'staging'|'production'`
  - ```ts
    type Principal =
      | { kind: 'session'; userId: string; sessionId: string; createdAt: Date }
      | { kind: 'pat'; userId: string; tokenId: string }
      | { kind: 'ci'; tokenId: string; orgId: string; projectId: string; scopes: CiScope[] };
    type CiScope = { env: EnvName; actions: ('read'|'publish')[] };
    ```
  - `type Permission = 'org.read'|'member.read'|'audit.read'|'member.leave'|'org.create'|'org.rename'|'org.transfer'|'member.manage'|'member.manage_admins'|'invitation.manage'|'project.write'|'app.write'|'channel.write'|'catalog.delete'|'key.write'|'ci_token.manage'|'env.act'|'user.self'|'invitation.accept'|'session.manage'|'device.approve'|'account.manage'`
  - **Non-org permissions** need no role:
    - `user.self`: a session or PAT, never CI. Covers `GET /v1/me` and listing or revoking your own tokens; a PAT may revoke only itself, enforced in the service.
    - `invitation.accept`: session only. Covers accepting an invitation as the invited user.
    - `session.manage`: session only. Covers listing and revoking sessions, and security events.
    - `device.approve`: session only, no fresh check.
    - `account.manage`: session only, fresh. Covers two-factor and password.
    - `org.create`: a session or PAT.
  - `ROLE_ALLOWS: Record<Role, Permission[]>`, exactly spec §5.3:
    - `env.act` and `channel.write` on production need admin or above
    - `member.manage_admins`, `org.rename` and `org.transfer` are owner only
    - `catalog.delete` (delete projects and apps) is admin and owner only (Ruling R4)
    - `audit.read` (read the audit log) and `member.leave` (leave the organization) are every role, like `org.read` and `member.read`; a CI token never has them
  - `SESSION_ONLY: Permission[] = ['member.leave','invitation.accept','invitation.manage','member.manage','member.manage_admins','org.rename','org.transfer','ci_token.manage','session.manage','device.approve','account.manage']`
  - `NEEDS_FRESH: Permission[] = ['member.manage','member.manage_admins','org.transfer','ci_token.manage','key.write','account.manage']`. `key.write` applies to sessions only; a PAT is allowed.
  - `decide(input: { principal: Principal; role?: Role; permission: Permission; env?: EnvName }): 'allow'|'forbidden'|'reauth_required'`, a pure function
  - `@Requires(permission: Permission, opts?: { envParam?: string })` and `@Public()`
  - `AuthzGuard` resolves the principal:
    - `Authorization: Bearer ota_pat_…` / `ota_ci_…` → hash lookup; expired or revoked is 401
    - otherwise the Better Auth session cookie; an unverified email is 403 `email_unverified`
    - for `:org` routes it resolves the membership through `resolveMembership`, or for CI tokens checks that the token's org slug matches; a mismatch is 404
    - it sets `req.ctx: RequestContext = { principal, org?: { id, slug, role? }, requestId, ip, userAgent }`
  - `tenantTx<T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T>` = `withTenant(db, ctx.org.id, fn)`
  - `audit(tx: Tx, ctx: RequestContext, action: string, target: { type: string; id: string }, changes?: Record<string, { from?: unknown; to?: unknown }>): Promise<void>`
  - `class ApiError extends Error { constructor(code, status, message, fields?) }`, a filter producing the Global Constraints body, and `ZodPipe` rejecting unknown keys (422 with `fields`)

- [ ] **Step 1: Write the failing tests**
  - `permissions.test.ts`, table-driven over `decide`:
    - viewer gets `org.read` allow, `project.write` forbidden
    - developer gets `env.act` with staging allow, production forbidden
    - admin gets `env.act` with production allow
    - a PAT with `member.manage` is forbidden even for an owner
    - a PAT with `key.write` is allowed for an admin
    - a session older than 15 min with `ci_token.manage` is `reauth_required`
    - a CI token with `env.act` staging and the `publish` scope is allowed; with production not in its scopes, forbidden
  - `pipeline.test.ts`, with a test-only controller registered in the test module:
    - no credential → 401 body shape
    - an unknown `ota_pat_x` → 401
    - extra body key → 422 with `fields`
    - `:org` the caller isn't in → 404
    - **meta test:** every route registered in the real `AppModule` (via Nest `DiscoveryService`/`Reflector`) has `@Requires` or `@Public`
    - the existing routes keep working under `AuthzGuard`: `GET /v1/me/sessions`, `DELETE /v1/me/sessions/:id` and `GET /v1/me/security-events` answer a fresh session with 2xx and a PAT with 403 `forbidden`
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.** Retrofit the routes earlier tasks built (Ruling R3):
  - `@Public()` on `GET /health` and `GET /v1/auth/providers`
  - `@Requires('user.self')` on `GET /v1/me`
  - `@Requires('session.manage')` on the three routes in `server/src/me/security.controller.ts` (`GET /v1/me/sessions`, `DELETE /v1/me/sessions/:id`, `GET /v1/me/security-events`), and drop their `requireVerifiedSession` calls (Task 4's temporary check): the guard's `req.ctx.principal` gives the user and session ids
  - Token lookups: PATs through a plain query on `personal_tokens` (global); CI tokens through `resolveCiToken`. `last_used_at` is updated when it's older than 60 s.
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): credential resolution, permission table and request pipeline`

### Task 8: Organizations, members, invitations

**Files:**
- Create: `server/src/orgs/{orgs.controller.ts,orgs.service.ts,members.controller.ts,invitations.controller.ts,invitations.service.ts,slug.ts}`, `server/test/orgs.test.ts`, `server/test/invitations.test.ts`

**Interfaces:**
- Produces:
  - `validateSlug(s: string): string`, which throws `ApiError` 422 (pattern and reserved list from Global Constraints)
  - **Organizations:**
    - `POST /v1/orgs {name, slug}` → 201 `{ id, slug, name }` (`org.create`; session or PAT; audit `org.created`)
    - `GET /v1/orgs` → my orgs via `memberOrgs`
    - `GET /v1/orgs/:org` (`org.read`); `PATCH /v1/orgs/:org {name}` (`org.rename`)
  - **Members:**
    - `GET /v1/orgs/:org/members` (`member.read`: every role, never a CI token) → `[{ userId, email, name, role, joinedAt }]`
    - `PATCH /v1/orgs/:org/members/:userId {role}`: `member.manage`, and `member.manage_admins` when the old or new role is admin or owner
    - `DELETE /v1/orgs/:org/members/:userId` (`member.leave` at the route: every role, browser session only): self-leave is allowed for any role except the last owner (browser session only); removing someone else needs `member.manage`, plus `member.manage_admins` for an admin or owner target, checked in the service
    - `POST /v1/orgs/:org/transfer-ownership {userId}`: the target becomes owner; the caller stays owner unless `demoteSelf: true`
  - **Invitations:**
    - `POST /v1/orgs/:org/invitations {email, role}`, where role ≠ owner → 201, and an email with a link to `${dashboardUrl}/invite/<token>`. Inviting an admin also needs `member.manage_admins`. A second pending invitation to the same email is 409 (accepted extra, best effort: two parallel requests can both pass, since there is no partial unique index; resend is the way to mail again)
    - `GET` lists pending ones; `POST …/:id/resend`; `DELETE …/:id` revokes
    - `GET /v1/invitations/:token` (public) → `{ orgName, role, email }`, or 404
    - `POST /v1/invitations/:token/accept` (`invitation.accept`: a browser session only, so a PAT gets 403 from `decide()`) → `acceptInvitation`
  - Last-owner protection: inside `tenantTx`, `SELECT … FROM memberships WHERE org_id=$1 AND role='owner' FOR UPDATE` before any demote or removal; if it would leave zero owners, 409.
  - Audit actions: `org.created`, `org.renamed`, `member.role_changed`, `member.removed`, `member.left`, `ownership.transferred`, `invitation.created`, `invitation.resent`, `invitation.revoked`, `invitation.accepted`.

- [ ] **Step 1: Write the failing tests**
  - `orgs.test.ts`:
    - create org → creator is owner, audit row `org.created`
    - duplicate slug → 409; reserved `api` → 422; `A-b` → 422
    - **two parallel creates of the same slug** → one 201, one 409
    - a developer `PATCH` org → 403; an admin making someone admin → 403; an owner → 200
    - **two owners demoting each other in parallel** → exactly one 409, the org still has ≥1 owner
    - the last owner leaving → 409
    - a PAT `PATCH` member → 403
    - a session older than 15 min changing a role → `403 reauth_required`
  - `invitations.test.ts`:
    - admin invites `" New@X.com "` → email to `new@x.com`
    - accept by a user who signed up with `new@x.com` through GitHub → member with the role, audit `invitation.accepted`
    - accept by a user with another email → 404, and no membership
    - accepting the same token twice → second 404
    - revoked → 404; expired (fake clock +8 days) → 404
    - invitee already a member → 409
    - developer invites → 403
    - `role: 'owner'` → 422
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.** Invitation tokens are `<org UUID, base64url>.<32 random bytes, base64url>`; only the SHA-256 of the whole token is stored. (Amended in the Task 8 review: the public `GET /v1/invitations/:token` preview runs before any org is known, and spec §5.8 fixes the `SECURITY DEFINER` allowlist at six functions with no preview lookup. The org part lets the preview run under RLS with `ota.org_id` set from it, and the query still filters on `token_hash`; a tampered org part changes the hash and finds nothing. Cost: the internal org UUID appears in invite links. The alternative, a 7th definer function `auth_invitation_preview(token_hash)`, would change spec §5.8 and its guard test.)
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): organizations, members and invitations`

### Task 9: Projects, apps, environments, channels

**Files:**
- Create: `server/src/projects/{projects.controller.ts,apps.controller.ts,channels.controller.ts,catalog.service.ts}`, `server/test/catalog.test.ts`

**Interfaces:**
- Produces:
  - **Projects:** `POST|GET /v1/orgs/:org/projects`; `GET|PATCH|DELETE /v1/orgs/:org/projects/:project`. Create and rename need `project.write`; delete needs `catalog.delete` (admin and owner, Ruling R4, enforced by the guard). Deleting a project deletes its apps; it's allowed while none of them has releases, which until build 2 is always.
  - **Apps:** `POST|GET …/projects/:project/apps {name, slug, framework: 'expo'|'react-native', platforms: ('android'|'ios')[] (1–2, unique)}`. Creating an app also creates 3 environments, each with a `default` channel, in one transaction. `GET|PATCH|DELETE …/apps/:app`. Delete needs `catalog.delete` (admin and owner, Ruling R4, enforced by the guard); while no releases exist it always succeeds.
  - **Environments:** `GET …/apps/:app/environments` → `[{ name, channels: [{ name }] }]`.
  - **Channels:**
    - `POST …/environments/:env/channels {name}` and `DELETE …/channels/:channel`
    - permission `channel.write` with `envParam: 'env'` (production is admin or above); both routes sit under `…/environments/:env/` so the env is in the URL. `decide()` fails closed (Task 7 review): a `channel.write` or `env.act` route without `envParam` is forbidden below admin
    - deleting `default` → 409
  - Audit: `project.created|renamed|deleted`, `app.created|renamed|deleted`, `channel.created|deleted`.
  - **CI project scope (Task 7 review):** a CI token belongs to one project (`principal.projectId`), and `AuthzGuard` only checks its org. One shared project resolver, used by every `:project` route and every route below it, answers 404 when `ctx.principal.kind === 'ci'` and the resolved project id differs from `principal.projectId`. `GET /v1/orgs/:org/projects` with a CI token lists only its own project. No catalog handler may look up `:project` on its own.

- [ ] **Step 1: Write the failing tests** in `catalog.test.ts`:
  - developer creates a project and an app → 3 environments × `default`
  - `platforms: []` → 422; `framework: 'flutter'` → 422
  - **two parallel app creates with the same slug** → one 409
  - developer adds a channel `beta` to staging → 201
  - developer adds one to production → 403; admin → 201
  - `Beta!` → 422
  - delete `default` → 409
  - viewer `POST` project → 403
  - a project slug from org B used under org A's URL → 404
  - a CI token (scope staging/read) for project A: `GET …/projects/:projectA` → 200; `GET …/projects/:projectB`, `GET …/projects/:projectB/apps` and `GET …/apps/:app/environments` under project B → 404
  - every write has an audit row with actor and target
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): projects, apps, environments and channels`

### Task 10: App public signing keys

**Files:**
- Create: `server/src/keys/{keys.controller.ts,parse-public-key.ts}`, `server/test/keys.test.ts`, `server/test/fixtures/keys/*` (generated by the test setup with `node:crypto`, not committed private keys)

**Interfaces:**
- Produces:
  - `parsePublicKey(pem: string, algorithm: 'ed25519'|'rsa-v1_5-sha256'): { pem: string }`. It returns the normalized SPKI PEM. For RSA it also accepts a PEM X.509 certificate and stores the certificate PEM as given. It throws `ApiError` 422:
    - `private_key_rejected` when the input parses as a private key, in any PEM or PKCS#8 form
    - `wrong_algorithm`
    - `rsa_too_small` under 2048 bits
    - `invalid_key`
    - input over 16 KB is 422 before parsing
  - `POST …/apps/:app/keys {algorithm, keyId?='main', publicKey}` (`key.write`) → 201 `{ id, algorithm, keyId, status:'active' }`
  - `GET …/apps/:app/keys`; `POST …/keys/:id/retire`
  - Audit: `key.registered`, `key.retired`, and `key.private_key_rejected` (with no key material in `changes`)

- [ ] **Step 1: Write the failing tests** in `keys.test.ts`:
  - an Ed25519 public PEM → 201
  - an RSA-2048 public PEM → 201; an RSA certificate → 201; an RSA-1024 → 422 `rsa_too_small`
  - an Ed25519 key sent as `rsa-v1_5-sha256` → `wrong_algorithm`
  - an Ed25519 **private** PEM → 422 `private_key_rejected` + an audit row, and no `app_keys` row; the private PEM text appears in no table (search `audit_events.changes::text`, `app_keys`)
  - a duplicate `keyId` → 409
  - retire → `status: 'retired'`
  - developer → 403; admin with a PAT → 201; admin session older than 15 min → `reauth_required`
  - garbage → `invalid_key`
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement** with `crypto.createPublicKey` and `createPrivateKey` probing. Use `X509Certificate` for certificates.
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): app public signing keys, private keys rejected`

### Task 11: CI tokens, personal tokens, device login

**Files:**
- Create: `server/src/tokens/{tokens.ts,ci-tokens.controller.ts,personal-tokens.controller.ts,device.controller.ts,device.service.ts}`, `server/test/tokens.test.ts`, `server/test/device.test.ts`

**Interfaces:**
- Produces:
  - `mintToken(kind: 'pat'|'ci'): { value: string; hash: string; prefix: string }`
  - **CI tokens:**
    - `POST /v1/orgs/:org/projects/:project/ci-tokens {name, expiresInDays: 1..365, scopes: CiScope[] (≥1)}` → 201 `{ id, name, token, prefix, expiresAt, scopes }`, with the token shown once (`ci_token.manage`)
    - `GET` → no token values; `DELETE …/:id` revokes
  - **Personal tokens:** `GET /v1/me/tokens`; `DELETE /v1/me/tokens/:id` (session, or the token itself for `ota logout`)
  - **Device flow:**
    - `POST /v1/device/code {clientName?}` (public, rate-limited 10/min per IP, keyed on `request.ip` so it honours `OTA_TRUST_PROXY`; a test like `rate-limit.test.ts`'s proxy test shows two clients behind a trusted proxy get separate limits) → `{ device_code, user_code, verification_uri: '${dashboardUrl}/device', verification_uri_complete, expires_in: 600, interval: 5 }`
    - `POST /v1/device/approve {user_code, decision: 'approve'|'deny'}` (`@Requires('device.approve')`: any verified session, no fresh check)
    - `POST /v1/device/token {device_code}` (public) → per RFC 8628: 400 `{ error: 'authorization_pending'|'slow_down'|'access_denied'|'expired_token' }`, or 200 `{ access_token: 'ota_pat_…', token_type: 'bearer', expires_in: 7776000 }`, issued exactly once
  - Audit: `ci_token.created`, `ci_token.revoked`. Security events: `pat.created`, `pat.revoked` (add these to `SecurityAction`).

- [ ] **Step 1: Write the failing tests**
  - `tokens.test.ts`:
    - an admin creates a CI token with scopes staging/[read, publish]; the token works on a project read route, and a test route requiring `env.act` staging allows it while production → 403
    - the same token on another project in the same org → 404 (Task 9's project resolver, which this task must not bypass); on another org → 404
    - `expiresInDays: 0` and `366` → 422
    - **revoke, then use immediately → 401**; **expiry passes (fake clock) → 401**
    - the DB stores no token value (`ci_tokens.token_hash` ≠ token; no column contains the token)
    - a developer creating a CI token → 403; a PAT creating one → 403
  - `device.test.ts`:
    - code → poll is `authorization_pending`
    - polling twice within 5 s → `slow_down`
    - a session approves `user_code` → poll returns a PAT; a second poll → `expired_token`
    - the PAT works on `GET /v1/me`
    - deny → `access_denied`
    - after 10 min (fake clock) → `expired_token`
    - a PAT can't call `/v1/device/approve` → 403
    - a wrong `user_code` → 404
    - `DELETE /v1/me/tokens/:id` with the PAT itself → then 401
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.** No token-validation cache: every request hashes and looks up.
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): ci tokens, personal tokens and device login`

### Task 12: Audit-log reading and the OpenAPI contract

**Files:**
- Create: `server/src/audit/audit.controller.ts`, `server/src/http/openapi.ts`, `server/test/audit-read.test.ts`, `server/test/openapi.test.ts`

**Interfaces:**
- Produces:
  - `GET /v1/orgs/:org/audit-events?action=&actorId=&targetType=&targetId=&since=&until=&cursor=&limit=` (`audit.read`: any role, never a CI token, because audit rows carry no project) → `{ items: AuditEvent[], nextCursor: string|null }`, newest first
  - `GET /v1/openapi.json` (public), an OpenAPI 3.1 document generated from the zod route schemas (library choice left to the builder)

- [ ] **Step 1: Write the failing tests**
  - `audit-read.test.ts`:
    - 120 events → first page 50, `nextCursor`, three pages cover all with no duplicates
    - `limit=500` → 422
    - `action=member.role_changed` filters
    - a viewer can read; org B's events never appear for org A
    - events carry the stored actor unchanged (ruling, Task 7 review; spec 5.7): `actor.type` `user` (`userId`, `sessionId`), `personal_token` (`userId`, `tokenId`, `prefix`) or `ci_token` (`tokenId`, `prefix`)
  - `openapi.test.ts`: every `/v1` route found by the Task 7 meta test appears in the document's `paths`.
- [ ] **Step 2: Run and watch them fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run until they pass.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): audit log reading and openapi document`

### Task 13: Tenant-isolation suite and permissions matrix

**Files:**
- Create: `server/test/isolation.test.ts`, `server/test/matrix.test.ts`, `server/test/helpers/world.ts`

**Interfaces:**
- Produces:
  - `buildWorld(t): Promise<World>`: orgs A and B, each with:
    - a session and PAT for every role
    - a project with an app (environments and channels), a key, an invitation
    - CI tokens: staging read+publish, and production read
  - `ROUTES: { method; path(w: World, org: 'A'|'B'): string; body?(w): object; permission: Permission; env?: EnvName }[]`, one entry per `/v1` route. A check asserts the list equals the discovered route set.

- [ ] **Step 1: Write the failing tests**
  - `isolation.test.ts`: for every org-scoped route in `ROUTES`, each of B's credentials (all roles, PAT, CI) against A's URLs → 404. Row counts of every tenant table for A are unchanged (snapshot before and after).
  - `matrix.test.ts`:
    - for every route × role × credential kind (session fresh, session stale, PAT, CI token), the status equals the `decide()` expectation (2xx, 403 `forbidden`, 403 `reauth_required`, 404 for CI outside scope)
      - note: `decide()` runs first, in the guard. A CI token on its own organization's URL gets 403 `forbidden` whenever `decide()` refuses the permission, even for another project; 404 for another project of its organization comes only where `decide()` allows (for example `org.read` with `read` scope). Another organization's URL is 404 before `decide()` runs. This is intended; do not "fix" the 403s into 404s.
    - the table is generated from `ROLE_ALLOWS`, `SESSION_ONLY` and `NEEDS_FRESH`, so the code and the spec §5.3 table can't drift
    - one hand-written spot check per row of spec §5.3
    - **hand-written overrides** for the rules that live in services, not in the declared permission, so the generated table can't see them (the route keeps its row; these cases replace the generated expectation):
      - `DELETE /v1/orgs/:org/members/:userId` declares `member.leave` (every role, session only), but removing **someone else** needs `member.manage` (viewer/developer → 403, admin → 204, stale session → 403 `reauth_required`, PAT → 403) and, for an admin or owner target, `member.manage_admins` (admin → 403, owner → 204). Removing **yourself** is allowed for every role with a session; a PAT → 403; the last owner → 409
      - `PATCH /v1/orgs/:org/members/:userId` declares `member.manage`, but when the old or new role is admin or owner it also needs `member.manage_admins` (admin → 403, owner → 200)
      - `POST /v1/orgs/:org/invitations` declares `invitation.manage`, but `role: 'admin'` also needs `member.manage_admins` (admin → 403, owner → 201)
      - `POST /v1/invitations/:token/accept` declares `invitation.accept`, which is session only, so a PAT → 403 straight from the generated table (no override needed)
- [ ] **Step 2: Run and watch them fail** (meaning the suite runs, and any failure points at a real gap). Expected: the new tests run; failures, if any, show a route or rule to fix.
- [ ] **Step 3: Fix any gaps** they reveal, test-first in the owning module.
- [ ] **Step 4: Run the whole server suite.** Expected: PASS.
- [ ] **Step 5: Commit** `test(server): tenant isolation suite and permissions matrix`

### Task 14: Minimal auth pages (dashboard)

**Files:**
- Create:
  - `dashboard/app/(auth)/{sign-in,sign-up,verify-email,forgot-password,reset-password,two-factor}/page.tsx`
  - `dashboard/app/device/page.tsx`, `dashboard/app/invite/[token]/page.tsx`, `dashboard/app/welcome/page.tsx` (first-run "name your organization")
  - `dashboard/lib/auth-client.ts`, `dashboard/lib/api.ts`
  - `dashboard/test/auth-pages.test.tsx`
- Modify: `dashboard/package.json`

**Interfaces:**
- Consumes: Better Auth client at `${NEXT_PUBLIC_OTA_API_URL}/api/auth` (default `http://localhost:4000`), plus `GET /v1/auth/providers`, `GET/POST /v1/invitations/:token[/accept]`, `POST /v1/device/approve`, `POST /v1/orgs` and `GET /v1/me`.
- Produces:
  - `authClient` from `better-auth/react` `createAuthClient` with the two-factor client plugin and `fetchOptions: { credentials: 'include' }`, so Better Auth's signed `two_factor` cookie goes with the verify calls
  - the `/two-factor` page: the "enter two-factor code" page. Password sign-in navigates there on `twoFactorRedirect`, and the server's Google/GitHub callback redirects there with no session (`server/src/auth/account-security.ts`). It takes a 6-digit TOTP code and calls `authClient.twoFactor.verifyTotp({ code })` (`POST /api/auth/two-factor/verify-totp`), or, through a "Use a backup code" switch, `authClient.twoFactor.verifyBackupCode({ code })` (`POST /api/auth/two-factor/verify-backup-code`). On success it navigates to `/`; on an error it shows the error text and stays.
  - `api<T>(path, init?)`: fetch with `credentials: 'include'`, which throws the error body

- [ ] **Step 1: Write the failing tests** in `auth-pages.test.tsx` (Testing Library, with `authClient` and `api` mocked):
  - **Sign-in:** shows Google/GitHub buttons only when `/v1/auth/providers` says so; submitting email and password calls `signIn.email` with the normalized email; a `twoFactorRedirect` response navigates to `/two-factor`.
  - **Two-factor:** entering a 6-digit code calls `twoFactor.verifyTotp` with that code and navigates to `/` on success; the backup-code switch calls `twoFactor.verifyBackupCode` instead; an error response shows its text and doesn't navigate; `authClient` is built with `credentials: 'include'` (assert on the `createAuthClient` options).
  - **Device:** shows `ABCD-EFGH` from `?user_code=` and sends approve or deny.
  - **Invite:** shows the org name and role, and "Accept" posts accept.
  - **Welcome:** shows the slug error text from a 422.
  - **Reset password:** rejects a 9-char password before submit.
- [ ] **Step 2: Run and watch them fail.** Run: `pnpm --filter @ota/dashboard test`. Expected: FAIL.
- [ ] **Step 3: Implement** plain, accessible forms (labels, error text). No styling work.
- [ ] **Step 4: Run until they pass,** then a manual smoke on the Mac:
  - start the server and dashboard
  - sign up with email and password, verify through Mailpit at `http://localhost:8025`, and sign in
  - turn on two-factor for that user (no dashboard page does this yet: `curl` `POST /api/auth/two-factor/enable` with the session cookie and the password, then confirm the first code with `POST /api/auth/two-factor/verify-totp`), sign out, sign in again, and finish on `/two-factor` with a TOTP code; repeat once with a backup code
  - create an org
  - approve a device code fetched with `curl -X POST localhost:4000/v1/device/code`

  Record the steps and result in `server/README.md`.
- [ ] **Step 5: Commit** `feat(dashboard): minimal auth pages`

### Task 15: Docs, roadmap note and final checks

**Files:**
- Create: `server/README.md` (setup: `scripts/setup-env.sh` → `docker compose up -d --wait` → `db:setup` → `db:migrate` → `dev`; how to create the Google and GitHub OAuth apps with exact callback URLs `${OTA_PUBLIC_URL}/api/auth/callback/google` and `/github`; Mailpit UI; a deploy note for a Postgres where `db:setup` can't run as superuser: an admin role must run `GRANT SET ON PARAMETER ota.org_id TO ota_owner` once, after creating the roles and before `db:migrate`, or the migration fails with 42501, as the Postgres note in `infra/README.md` explains; and a deploy note on `OTA_TRUST_PROXY`: behind a reverse proxy or load balancer it must list the proxy's addresses (IPs or CIDRs), or every client shares the proxy's IP, so one attacker's 5 wrong passwords lock sign-in for everyone behind it for up to 15 minutes; never trust addresses a client can reach the server from directly)
- Modify: `docs/ROADMAP.md` (add a Phase 2.1 status line under Phase 2 with a link to the spec)

- [ ] **Step 1: Run the full checks.** Run: `pnpm lint && pnpm typecheck && npx turbo run test --force && pnpm build`. Expected: all pass, 0 cached.
- [ ] **Step 2: Exit check.** Run: `git diff --stat main..HEAD -- poc cli sdk`. Expected: empty.
- [ ] **Step 3: Write the README and the roadmap note. Commit** `docs(server): backend core setup and roadmap status`

## Exit check

- Every spec §2 goal maps to a passing test.
- The isolation suite and the permissions matrix are green in CI.
- `server/docs/auth-secrets.md` lists every value Better Auth stores and how it is protected.
- `git diff --stat main..HEAD -- poc cli sdk` is empty.
