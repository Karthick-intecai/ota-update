# Phase 2.1 backend core — rulings and follow-ups

Decisions made during the build on the owner's behalf, and the small findings left for later. Source: the build ledger, before the scratch workspace was deleted.

## Open until the pull request

- Task 1: parked — CI run must show mail healthy, setup-env.sh and db:setup passing — Ruling: unverifiable until the branch is pushed; local evidence (test-compose.sh pass, ota-mail-1 healthy) stands; I check it on the PR's first CI run — costs one CI fix commit if wrong.
- Task 14: parked — manual smoke in a visible browser incl. the device deny path — Ruling: needs a person; the implementer ran steps 1–8 headless with Playwright against the real pages, cookies and CORS; I hand the README steps to the user at the finish — costs a dashboard fix if a visible-browser run differs.

## Rulings

- Preflight: Ruling R1: assertAppRoleIsSafe runs in bootstrap() (startup), not in createApp; createApp(config?) connects lazily so /health works without a DB — spec "refuses to start" is about startup — costs nothing if wrong.
- Preflight: Ruling R2: Task 2 installs and pins better-auth exactly (latest stable, never beta) plus its twoFactor plugin, to generate the auth tables; Task 4 configures it — keeps one version across tasks — costs nothing if wrong.
- Preflight: Ruling R3: Task 7 adds @Public to /health and /v1/auth/providers, @Requires('user.self') to /v1/me, @Requires('session.manage') to /v1/me/sessions* and /v1/me/security-events; Task 4's temporary session check is replaced by AuthzGuard — needed for the meta test — costs nothing if wrong.
- Preflight: Ruling R4: add Permission 'catalog.delete' (admin, owner) for project/app delete instead of a service-only role check, so the generated matrix covers it — spec §5.3 "Delete projects and apps: admin+" — costs one extra enum value if wrong.
- Preflight: Ruling R5: POST /v1/orgs calls createOrg (definer), then writes the org.created audit row inside withTenant(newOrgId) — audit must be in RLS context; still one request — small window where org exists without its audit row if the second transaction fails; acceptable (logged error) — if wrong, move org creation + audit into the definer function.
- Preflight: Ruling R6: implementers start only postgres, s3, mail locally (`docker compose -f infra/docker-compose.yml up -d --wait postgres s3 mail`); ClickHouse/Valkey stay stopped on this Mac; CI still starts everything and runs check.sh — costs a CI-only failure if check.sh/mail wiring is wrong.
- Preflight: Ruling R7: with Google unset, assert the social sign-in request for google is not a redirect to Google and has status ≥ 400 (exact 400 vs 404 is the library's) — costs nothing if wrong.
- Preflight: Ruling R8: time-based tests age rows in the DB (session.created_at, expires_at, invitation/token/device expires_at) instead of faking the clock — same behaviour, no fake timers against real DB/network — costs nothing if wrong.
- Preflight: Ruling R9: Task 14 writes the manual-smoke section into server/README.md (creating it if absent); Task 15 completes the README — costs nothing if wrong.
- Workflow launched: run wf_ee80afb3-925 (task wdj92pgaq), script ~/.claude/projects/-Users-abcom-Developer-MobileProject-ota-update/d1d3cad4-1e63-4ff6-bcf2-2aeb9d4af928/workflows/scripts/sdd-backend-core-wf_ee80afb3-925.js — resume with resumeFromRunId if interrupted. Ruling R10: fix rounds 1–3 dispatch a fresh implementer with the brief, report file and findings (workflow agents can't be resumed) — the report file carries memory — costs some re-reading per round. Ruling R11: the task reviewer runs review-package itself (output stays out of the controller context); a checker agent resolves ⚠️ cannot-verify items; plan-mandated findings come back to me for a ruling instead of entering the loop; the run stops at a tripped breaker or a second BLOCKED for my adjudication.
- Task 1: parked — CI run must show mail healthy, setup-env.sh and db:setup passing — Ruling: unverifiable until the branch is pushed; local evidence (test-compose.sh pass, ota-mail-1 healthy) stands; I check it on the PR's first CI run — costs one CI fix commit if wrong.
- Task 1: Ruling: server uses its own database `ota_server` owned by ota_owner (created by db:setup), separate from POC 4's `ota` db — avoids the `apps` clash and gives ota_owner CREATE for drizzle's schema — costs nothing if wrong.
- Task 1: Ruling: tests get their own database `ota_server_test` (created by db:setup, same owner/grants; testEnv points at it) so resetDb never wipes `pnpm dev` data — carried into Task 2 — costs a little setup code if wrong.
- Task 1: Ruling: db:migrate and dev load infra/.env via --env-file-if-exists like db:setup — carried into Task 2 — costs nothing if wrong.
- Orchestration: Ruling R12: a fix round that makes no commit and addresses nothing ends the loop early and comes to me (Task 1 burned 4 empty rounds); agents are told GitHub CI runs only after the final push, so CI-run evidence is checked at PR time — costs nothing if wrong.
- User chose slimmer reviews (option B). Stopped run wf_59cd041f-6e8 mid-Task-6 (11 uncommitted files kept in the tree). Ruling R13: checker and re-reviewer run on sonnet; implementer, fixer and main task reviewer stay on the session model; checker still runs only when the review has cannot-verify items; Task 6's new implementer continues from the uncommitted partial work — costs some re-review depth on fix diffs if wrong.
- Task 6: complete (commits d9f1175..648a722, review clean after 1 fix round). Ruling R14: Task 6's fixer amended the plan (Task 7 retrofit list, Task 14 /two-factor page + credentials:'include'); accepted as consistent with spec §5.1/§6a and R3; regenerated the Task 14 brief with the amended text (Task 7's run carries the same content via R3) — costs nothing if wrong.
- Task 14: parked — manual smoke in a visible browser incl. the device deny path — Ruling: needs a person; the implementer ran steps 1–8 headless with Playwright against the real pages, cookies and CORS; I hand the README steps to the user at the finish — costs a dashboard fix if a visible-browser run differs.
- Final: Ruling: fix wave = Critical #1 + Important #2–5 + the two Review Focus tests; the reviewer's other "should fix" items (reset timing, unaudited private key with bad keyId, dashboard errorCallbackURL, OpenAPI per-route security) stay deferred minors — costs a follow-up PR if wrong.
- Final: Ruling: a password sign-up squatter whose victim clicks the unsolicited verification link keeps a working password until the victim resets it — inherent to email verification, outside the findings; the victim's reset/OAuth recovery paths now clear the squatter's other sign-ins — costs a follow-up hardening (e.g. don't verify accounts from an unrequested link) if wrong.

## Deferred minors

### Task 1

- setup-env.sh mktemp temp file in infra/ not git-ignored and no trap (could leave secrets in an un-ignored file).
- assertAppRoleIsSafe checks relowner = role only, misses ownership via role membership (use pg_has_role(..., 'USAGE')).
- db-roles.test table-owner test can leave public.ota_test_owned behind if it fails mid-way.
- setup-roles.ts sends role passwords as DDL literals (may hit Postgres error log).
- setup-roles.ts rollback in catch is unguarded and can mask the original error.
- vitest prints a Vite configLoader 'native' warning on every run (pre-existing).
- setup-env.sh appends missing keys to an existing infra/.env (acceptable scope growth).
- setup-env.sh value_of() doesn't strip quotes/inline comments the way Node parseEnv does (quoted passwords give wrong DATABASE_URL).
- setup-env.sh never refreshes existing DATABASE_URL lines after a password/port change.

### Task 2

- server/src/db/schema/audit.ts:43 (security_events.user_id ON DELETE CASCADE): RI cascade actions run as the table owner, not as ota_app. So deleting a user, which ota_app has DELETE rights to do, silently deletes that user's security_events rows. That gets around the 'append-only' guarantee that the
- server/test/db-guard.test.ts:47-62: the guard only checks that a `tenant_isolation` policy exists with the right expression. Permissive policies are OR'd together, so a later migration that adds a second permissive policy (for example USING (true), or one keyed on something else) would defeat tenant
- server/src/db/schema/auth.ts / server/drizzle/0000_schema.sql:13,21,44-46,56-57: the Better Auth tables use `timestamp` without time zone with DEFAULT now(). Drizzle reads and writes them as UTC, but defaults filled by the database are in the session TimeZone. That is UTC in compose Postgres, but a
- server/src/db/schema/tokens.ts:66-67 (device_codes.user_code_hash UNIQUE across all rows, expired ones included): the 8-char user_code space is about 3.8e11. Keeping expired rows makes collisions on insert possible over time, and that would surface as a 23505 or 500 unless Task 11 retries generation
- Reported test output still contains the Vite `configLoader: 'native'` warning (carried over from Task 1). Per the review rules, warnings in test output are findings: silence it or fix its cause in server/vitest.config.ts.
- The task briefs are stale. They were generated at 13:28, before the fix, so they don't have either ruling. task-3-brief.md has no FORCE RLS / definer_* ruling. task-4-brief.md:97 has no id_token entry for auth-secrets.md. task-5-brief.md:84 and :90 still say 'access or refresh token' and 'not to sto
- The guard allows owner-only SELECT/INSERT policies on any tenant table, not just the ones the six functions need. The 'only on the tables the functions need' limit lives only in the plan text. This is acceptable because ota_app can't reach ota_owner policies, but Task 3's review should check the pol
- Task 5's account.update.before hook will also null the token columns on every credential-account update, such as a password reset. That is harmless because they're already null, but worth knowing when Task 5 is reviewed.

### Task 3

- server/src/db/definer.ts:277-278: resolveCiToken builds dates with new Date() on Postgres's timestamptz text (e.g. '2027-01-24 09:06:50.123456+00'). That format isn't the ECMAScript date-time format; it parses only through V8's lenient fallback, and microseconds are silently truncated. It works on N
- server/drizzle/0002_definer_functions.sql:203-205: audit_mirror_security_event leaves request_id NULL, and its actor has no session. Spec §5.7 lists the request ID, and an actor of 'user ID plus session'. ip and userAgent also end up twice, in their columns and inside changes, which §5.7 defines as
- server/drizzle/0002_definer_functions.sql:118-126: the public-ID algorithm is duplicated in SQL alongside newPublicId in src/ids.ts. It has to be, because the auth_create_org signature is fixed. But the only check that the two stay in step is a regex test. Fix: name src/ids.ts in the SQL comment (al
- server/src/db/definer.ts:226: the Role union is declared in the DB wrapper module. That is domain vocabulary, and the brief doesn't place it here. The report expects Task 7 to move it, so make sure it is moved rather than duplicated.
- Test output noise: the reported runs still print the Vite configLoader: 'native' warning, deferred from Task 1. The brief says the output must be pristine, so it should be fixed before the final push.
- Controller action: add the same deploy-note clause to .superpowers/sdd/2026-12-25-phase-2-backend-core/task-15-brief.md:63 so it matches the updated plan line 593. The implementer couldn't edit that file and asked for this in the fix report.
- Per the fix report, prettier --check already warned on both markdown files (plan and infra/README.md) before this change. Not caused by the fix.

### Task 4

- server/src/auth/rate-limit.ts:13,66-68: the lockout-level decay (back to 60 s once the window has expired and the last lockout ended at least 15 min ago) is new behaviour the spec does not define, and no test covers it. The doubling test calls endLockouts(), which sets locked_until to 1 s ago, so th
- server/src/auth/auth.ts:53: rateLimit.customRules {'/sign-in/email': false} has no test, as the report admits. If the key format is wrong, Better Auth's in-memory limiter would also apply in production and answer 429 in its own shape. A small test could build createAuth with NODE_ENV=production, or
- server/src/auth/mount.ts:732 and server/src/auth/rate-limit.ts:113-128: one endpoint now answers in two error shapes. Better Auth's own errors keep {code, message} (401 INVALID_EMAIL_OR_PASSWORD, 403 EMAIL_NOT_VERIFIED, 400 others). The mapped 422 and our 429 use {error:{code,message,fields}}. The d
- server/src/auth/mount.ts:54-58 and server/src/auth/session.ts:22-26: the same loop that converts IncomingHttpHeaders to WHATWG Headers is written out twice. Extract one helper, for example toWebHeaders(headers), in mount.ts or a small auth/http.ts.
- server/test/auth-password.test.ts: no test checks the Set-Cookie attributes the Global Constraints require (HttpOnly, SameSite=Lax, Secure unless OTA_PUBLIC_URL is http://localhost…). The values are only set in config at auth.ts:56-57. Assert them on the session cookie in signUpVerified, plus one st
- server/src/auth/auth.ts:33-35: sendResetPassword awaits the SMTP send for known emails only. Status and body are the same for known and unknown emails, as the spec requires, but the response time shows whether the account exists. Consider not awaiting the send (fire and log errors) so both paths tak
- Reported test output contains the Vite configLoader warning. It predates this task (deferred in Task 1), but warnings in the run are findings. Make sure it stays tracked until it is fixed.
- server/src/auth/rate-limit.ts check(): the in-flight cap also counts sign-ins with the right password. At most 5 sign-ins can be in flight at once per IP key, so a 6th user behind the same NAT signing in during the same argon2 window gets 429. When the refusal is only due to in-flight attempts, Retr
- Leaked reservations, for example from a crash or deploy in the middle of a request, are cleared only after a key has gone 60 s with no new reservation (reserved_at is refreshed on every allowed check). On a busy shared IP key they keep reducing the attempt budget until the key fills up and goes quie
- Better Auth's own IP detection (session.ip_address, which users see in their session list, and Better Auth's internal limiter) still reads X-Forwarded-For through its default advanced.ipAddress headers. server/src/auth/auth.ts does not configure advanced.ipAddress, so a client can spoof those values

### Task 5

- server/src/auth/pre-takeover.ts:21: the guard commits in its own transaction before Better Auth writes the account row, so a failed account insert, or a later assertValidUserInfo failure, leaves the password deleted and the sessions revoked with no linked provider. The report acknowledges this. Impa
- server/test/auth-oauth.test.ts:750-770 (OAuth state test): the plan asked that no verification identifier OR value contain the raw state. The implementer documented the deviation (accepted exception 3), and the plan allows correcting the entry. However, the test asserts nothing about the value, so i
- server/test/helpers/fake-providers.ts:166: the fake GitHub /user always returns email: null, so Better Auth's other branch is never exercised. In that branch it uses the PUBLIC profile email, which may not be the primary one. Spec 5.1 says GitHub 'uses the account's verified primary email'. Add a ca
- server/src/auth/mount.ts (X-Forwarded-For replacement) is outside the brief's file list. The change is justified and tested, but it also re-keys Better Auth's in-memory limiter for every /api/auth route. Behind a proxy without OTA_TRUST_PROXY, all clients now share one key. Note this in the OTA_TRUS
- server/src/auth/auth.ts:60: Google ID-token sign-in (POST /sign-in/social with idToken) stays enabled as unrequested extra attack surface. It is tested, but the spec names only the redirect OIDC flow. Set disableIdTokenSignIn: true unless One Tap or native sign-in is a planned product need, and reco
- server/test/helpers/fake-providers.ts:189: `void agent.close()` ignores the promise, so a close failure is silently swallowed. Attach a .catch that rethrows or logs, or make close async and update the interface.
- The reported test output includes Vite's `configLoader: 'native'` notice about vitest.config.ts. It predates this task but is still noise in the suite output. Silence it in vitest.config.ts or the vitest CLI flags in a follow-up.
- Task 6 brief (.superpowers/sdd/2026-12-25-phase-2-backend-core/task-6-brief.md:63,69) still says 'Create: server/src/security/security-events.ts' and types recordSecurityEvent as (db: Db, ...). The controller should tell the Task 6 implementer to extend the existing file, keep Db | Tx, and not recre
- The existing-account email tells users to 'add a password from settings', but no plan task builds that settings action, and Better Auth's setPassword is server-only. The controller should rule whether Task 14 or later adds it, or whether the message should point to 'Forgot password' (the report flag
- One decision note in the fix report is inaccurate: it says a legitimate user whose unverified Google account was removed can 'sign in with Google again, which then links normally because the email is now verified'. Linking requires the provider to report the email verified (trustedProviders []), so
- The event action name 'account.unverified_password_removed' is kept even when only provider accounts were removed (details.removed tells them apart). The plan's union is unchanged; renaming would be a plan-level decision.

### Task 6

- server/src/auth/account-security.ts:178-187 (startPendingSignIn): the two createVerificationValue calls ignore their results. Better Auth's own twoFactor after-hook (plugins/two-factor/index.mjs ~line 332-350) throws FAILED_TO_CREATE_VERIFICATION and rolls back the challenge row. Here, if a write fa
- server/src/auth/account-security.ts:141 and the verify branch: when a 2FA user signs in with Google or GitHub, the only event is signin.succeeded {method:'totp'|'backup_code'}. Which provider started the sign-in is lost from the security log the user reads. Fix: store the provider in the pending ver
- server/src/security/security-events.ts (SecurityAction) / account-security.ts: 'account.linked' is declared but nothing records it. The spec (5.7) does not require it, so this is not a spec miss. Still, a dead union member suggests linking is audited when it is not. Fix: record it when a provider ac
- server/src/auth/account-security.ts:113 (after hook): recordSecurityEvent runs after Better Auth has already created the session and its cookie. A DB error there (e.g. the pool's 10 s wait timing out) makes a completed sign-in answer 500 while the session row exists. The user sees a failure but hold
- server/src/me/security.controller.ts:132: a syntactically valid cursor UUID that is unknown or belongs to another user makes the row-compare subquery NULL, so the API silently returns an empty page with nextCursor null. It should not look like the end of the list. Fix: look up the cursor row first a
- The report says vitest prints a configLoader warning and an 'Isolate' hint on every run (from the unchanged vitest.config.ts). This is noise in the test output; fix the config, or record it as accepted, so real warnings stand out.
- Generated briefs task-7-brief.md and task-14-brief.md under .superpowers/ predate the plan edit and must be regenerated or patched by the controller (the report flags this).

### Task 7

- server/src/authz/tenant.ts:726: the signature is `tenantTx(db, ctx, fn)`, not the brief's `tenantTx(ctx, fn)`. The reasoning holds (one pool per app), but later briefs (Task 8 last-owner FOR UPDATE, Tasks 9-13) are written against the brief's signature. The controller should update the plan's interf
- server/src/http/error.filter.ts:901-904: Nest HttpExceptions with statuses outside CODE_BY_STATUS (405, 413, 415) get code 'bad_request', which is not in the Global Constraints code list. Bad requests generally (e.g. Nest's 400) also aren't a listed code. Fix: map 400/415 to 'validation_failed' at 4
- server/src/authz/authz.guard.ts:422-443: a PAT is honoured without re-checking the user's emailVerified (implementer concern). Harmless today, but if an email-change flow later clears emailVerified, PATs keep full access while the session is 403. Fix: join `user.emailVerified` in the PAT lookup (one
- server/src/authz/authz.guard.ts:436-441: the PAT `last_used_at` update is unconditional once the read sees a stale value, while the CI update has the 60 s condition in its WHERE. Concurrent requests can each write. Using the same conditional WHERE as the CI path would make the at-most-once-a-minute
- server/src/http/zod.pipe.ts:969: only a top-level ZodObject is made strict. A schema wrapped in `.transform()`, `.refine()` (ZodPipe in v4) or `z.union` passes unknown keys through silently, and so do nested objects unless written as z.strictObject. Fine for now, but the doc comment should say so, o
- Reported test output carries the Vite `configLoader: 'native'` warning (deferred since Task 1). It is still noise in every run and should be fixed or explicitly suppressed before the branch review.
- The test only covers a POST to the echo route. Other content types or oversized bodies (FST_ERR_CTP_BODY_TOO_LARGE, 413) are not pinned. This is non-blocking.
- The brief's wording that the CI project check lives in 'AuthzGuard or a shared resolver' is now only a plan line. Task 9 has to implement and test it, because nothing enforces it until then.

### Task 8

- server/src/orgs/orgs.service.ts:837,867,895,921,931 and :968-972: several writes rely on RLS alone and have no org filter in code: `tx.update(organizations).set({name})` with no WHERE, and update, delete and lockMember on memberships filtered by userId only. If Wall 2 were ever misconfigured, a rena
- server/src/orgs/invitations.service.ts:518,546: the mail is sent after commit, and a mailer failure surfaces as a 500 although the invitation was created. A retry then gets 409 'resend it instead'. Acceptable, since resend recovers, but consider catching the send error and returning 201 with a warni
- server/src/orgs/orgs.service.ts:813-816: isUniqueViolation turns any 23505 in the create transaction into 'This slug is taken'. Today only the slug index can fire there, but narrowing the check by constraint name would keep it honest.
- server/src/orgs/orgs.service.ts:913 and server/src/orgs/slug.ts:1018: the validation_failed ApiError (code, message and fields) is built by hand twice. A small `validationFailed(path, message)` helper next to conflict() in api-error.ts would remove the duplication.
- server/test/orgs.test.ts:1602-1612: by the report's own mutation check, the parallel-demote test caught a removed FOR UPDATE in only 1 of 3 runs. Holding the first transaction open, for example with a pg_sleep hook or by locking from a separate connection before firing the second request, would make
- server/test/invitations.test.ts: Review Focus 2 for invitations is covered only for the invite side (' New@X.com '). The accepting account's email is already lowercase. The SQL compares lower(trim()) on both sides, so this is a coverage gap only. A test that accepts with an account email of mixed ca
- Reported test output carries the Vite `configLoader: 'native'` warning. It has been deferred since Task 1, but it is still noise in the suite output and should be tracked to closure.
- server/src/orgs/orgs.service.ts:930-939: with demoteSelf, the caller's row is updated and audited as from 'owner' without reading their current role under the lock. A caller demoted concurrently would get a wrong audit 'from' value. This is an edge case, related to the implementer's own concern abou
- Plan Task 12 declares GET /v1/orgs/:org/audit-events on org.read. A CI read token could therefore read the audit log, including actor details. The implementer flagged this too. Use member.read or a new permission when Task 12 is built.
- The `member.read` name also covers DELETE (self-leave). It is only a naming nit, and the code comments explain it.

### Task 9

- server/src/projects/catalog.service.ts:333-356 and 431-436: createApp and createChannel resolve the project/app/environment without locking it. If an admin deletes the project or app at the same moment, the child insert blocks on the parent row lock. Once the delete commits, the insert fails with a
- server/src/projects/projects.controller.ts:71-73: `catalogName` and `renameBody` are shared zod schemas exported from a controller and imported by apps.controller.ts:105, so one controller depends on another. Move them to a small catalog schemas module, or into catalog.service.ts next to the view ty
- server/test/catalog.test.ts:916-923: the only viewer-forbidden write test is POST project. Viewer POST app, viewer PATCH, and viewer channel create are not tested. Today these rely only on the permission table, so add one table-driven loop of viewer writes, each expected to return 403.
- Reported test output still prints the Vite `configLoader: 'native'` notice. It predates this task and is tracked as deferred since Task 1, but it is still noise in every run and should be closed before the branch review.

### Task 10

- server/src/keys/keys.controller.ts:92-103 with keys.service.ts:231-243: the private-key check and its audit row happen only after ZodPipe passes. A private key sent with a bad keyId (e.g. 'has space') or an unknown algorithm gets 422 validation_failed and no key.private_key_rejected audit row. Spec
- server/src/keys/keys.service.ts:255-257: onConflictDoNothing() has no conflict target, so any unique violation, not just (app_id, key_id), turns into 'already has a key with this keyId'. Fix: pass target: [appKeys.appId, appKeys.keyId].
- server/test/keys.test.ts: no test for a concurrent duplicate keyId (two registers at once → one 201, one 409). The onConflictDoNothing path that the report calls race-safe is never exercised under concurrency. A Promise.all of two registers would cover it.
- Task 10 report, line 26: the test output still shows the Vite configLoader warning. It was there before this task, but per the brief any warning in test output is a finding. Track it for cleanup.

### Task 11

- server/test/tokens.test.ts:404: the test 'a CI token cannot list or revoke personal tokens' only checks the GET list (403). It never tries DELETE /v1/me/tokens/:id with a CI token, so the revoke half of its name is untested. Fix: add a DELETE with the CI bearer and expect 403, then check the target
- server/src/tokens/personal-tokens.controller.ts:98: a PAT sent at an unknown, revoked or other user's token ID gets 403, not 404. The report says 'another user's or an unknown token is 404', which is true only for sessions. The behaviour is fine: the same 403 for everything except itself leaks nothi
- server/src/tokens/tokens.ts:37: prefix = value.slice(0, 8) follows the Global Constraint word for word, but every PAT prefix is then the constant 'ota_pat_' and every CI prefix is 'ota_ci_' plus one character. Spec 5.5 says the prefix is kept 'for display', and as stored it can't tell tokens apart i
- server/src/tokens/device.service.ts:89: the user code is stored as plain SHA-256 over a space of about 2^38 (28^8), so anyone who can read the DB can reverse it in seconds. The impact is low because the 256-bit device code protects issuance. Still, an HMAC keyed with OTA_SECRET_KEY would make 'store
- server/src/tokens/device.service.ts:115: POST /v1/device/approve has no limit on wrong user_code guesses. Spec 5.5 point 4 says codes are 'rate-limited', and only /device/code (per IP) and polling (slow_down) are limited. A signed-in attacker could guess pending codes and attach victims' CLIs to the
- Review Focus 4 (a token revoked or expired between two requests gives 401): this task tests CI token revoke and expiry and PAT revoke, but not PAT expiry. It relies on the guard's existing expires_at check. Consider adding a test where a PAT expires and the next request is 401.

### Task 12

- server/test/audit-read.test.ts:751-763: the since/until boundary test cannot tell gte from gt or lt from lte. row4.createdAt is cut to milliseconds in JS, while the DB value carries microseconds, so the row sits strictly after at(0) unless its microsecond remainder happens to be 0. A wrong operator
- server/src/http/openapi.ts:366-371: responses carry no body schemas, so the document is a contract for inputs only. Spec 5.9 says it exists 'so the CLI and dashboard builds have a contract', and those clients need response shapes such as AuditEvent and { items, nextCursor }. The brief's wording ('ge
- server/src/http/openapi.ts:373: every non-public route is listed as accepting `session` or `bearer`, even routes that need a browser session (device approve, session.manage routes, invitations, role changes, CI-token create/revoke per spec 5.5). A generated client will assume a PAT works there. Fix:
- server/src/http/openapi.ts:242-248: deep imports of Nest internals (`@nestjs/common/constants`, `@nestjs/common/enums/route-paramtypes.enum`). The exports map allows them, but they are not public API and could break on a Nest minor bump. `RouteParamtypes` is also re-exported from '@nestjs/common/enu
- server/src/audit/audit.controller.ts:111 and :161: the session actor exposes the Better Auth session ID to every org member, viewers included. It is not a credential (the cookie holds the token), so this is acceptable under spec 5.7's 'user ID plus session'. Confirm no route accepts a session ID acr
- Reported test-output noise: the Vite 'configLoader native' warning about vitest.config.ts appears on every run. It predates this task, but warnings in test output should be fixed or silenced on purpose. Timing-sensitive earlier tests (auth-oauth, auth-2fa at the 5 s default timeout under argon2 load
- The redundant 30_000 override in auth-oauth.test.ts:355 is harmless; it can be removed.
- Green CI on ubuntu-latest with the new 30 s timeouts is unconfirmed until the branch is pushed. Check at PR time.

### Task 13

- server/src/orgs/orgs.service.ts:371 and server/src/orgs/invitations.service.ts:286: replacing the inline principal checks with userIdOf(ctx.principal) means a CI principal reaching these services now throws a plain Error, which becomes a 500. Before, the services answered 403 (remove went to assertA
- server/test/helpers/world.ts:734: in the isolation suite (B's credentials on A's URLs), DELETE /members/:userId targets the caller's own B userId for 12 of 14 callers, not a member of A. isolation.test.ts:1150 claims 'What the request would act on exists in A, so 404 can only come from the wall', wh
- server/test/matrix.test.ts:1260-1267: restore runs in a finally block, so a restore that throws replaces the real request or assertion error and makes failures misleading. Fix: run restore after the assertion, or catch its error and rethrow the original.
- server/test/matrix.test.ts:1349-1361: the spec 5.3 'read' row lists channels, but the spot check reads no channel path (only environments, which may embed channels). Add the channel read path, or say in a comment that environments carries the channels.
- Test-output noise: the report says the full run printed vitest's 'Isolate … workers spawned' performance tip and the pre-existing Vite configLoader 'native' warning. Both are noise in the suite output. Track the configLoader warning (deferred since Task 1) and silence or act on the vitest tip, e.g.
- Isolation coverage is limited to /v1/orgs/:org routes, which is what the brief asks for. It does not check B's credentials against A's user-scoped resources, such as DELETE /v1/me/tokens/<A's patId> and DELETE /v1/me/sessions/<A's session id>. Consider a few cross-user cases there, expecting 404 and
- The plan file already fails prettier --check (it did at HEAD~1); the implementer left it alone.
- Spec 5.8 line 309 is still looser than the implemented behaviour; the plan note is now the more precise statement.

### Task 14

- dashboard/lib/api.ts:958-967: a 2xx answer whose body isn't JSON (an HTML page from a misrouted proxy, or an empty 200) silently returns `undefined as T`, because `.catch(() => undefined)` swallows the parse failure on success too. Callers such as setPreview(undefined) then render a blank or 'Loadin
- dashboard/app/(auth)/sign-in/page.tsx:270-313: the page reads `emailPassword` from /v1/auth/providers but never uses it, so the email/password form shows even when the server reports it off. Fix: either render the form only when providers?.emailPassword !== false, or drop the field from the interfac
- dashboard/app/(auth)/sign-in/page.tsx:242-245: social sign-in passes no errorCallbackURL (the report admits this), so a provider failure lands on Better Auth's default error page on the API origin instead of back on /sign-in. Fix: pass errorCallbackURL: `${origin}/sign-in` and show `?error=` on the
- dashboard/lib/api.ts:930: `process.env.NEXT_PUBLIC_OTA_API_URL ?? 'http://localhost:4000'` does not fall back when the variable is set but empty (a common .env template line `NEXT_PUBLIC_OTA_API_URL=`). Every call then goes to a relative URL on the dashboard origin. Fix: use `||`.
- dashboard/test/auth-pages.test.tsx: the invite page's 401 sign-in link, the welcome page's `name` field error and the device page's typed-code path (no ?user_code=) have no tests. The report admits the first two. The logic is shared with tested paths, so the risk is low, but each is a two-line test.
- dashboard/test/auth-pages.test.tsx:1437-1438: the invite test asserts findByText(/Acme/) and getByText(/developer/). These are loose regex matches that would also pass if the role or org name showed up somewhere else. Asserting the exact <strong> text, or the sentence with a function matcher, would
- next dev and next build now print '- Experiments (use with caution): agentUpgrade'. The implementer reports this is Next listing the experimental flag that was set, not a warning. It is cosmetic only.
- The README step 10 expectation 'Failed to fetch (in Chrome)' depends on the browser. Safari shows 'Load failed' and Firefox 'NetworkError…'. The message text varies by browser, which is fine but not uniform.
- sign-in social() does not guard against double clicks because it has no busy state. This was the same before the fix.

### Task 15

- Server test output: the report says the run still writes Better Auth's own `ERROR [Better Auth]: ...` lines to stderr from the failure-path tests (reauth_required, account_not_linked, provider not found, state_mismatch). Noise in test output hides real errors. This predates the task and the fix touc
- `pnpm build` output still prints Next's '- Experiments (use with caution): agentUpgrade' line (dashboard, deferred since Task 14). It is build-output noise. Remove the experimental flag from the dashboard Next config, or record it as accepted.
- docs/ROADMAP.md:53 hard-codes '1518 server tests pass'. The count goes stale with the next test added, so the status line soon says something false. Drop the number or word it as a dated snapshot ('at the time of writing').
- server/README.md:208-216 (Manual smoke > Setup) says 'Follow Setup above, then start the dashboard in another terminal'. But Setup step 5 already starts `pnpm --filter @ota/server dev`, and the code block then lists the server `dev` command again. A reader following both blocks starts the server twi
- Commit c6b99ce (server/vitest.config.ts -> .mts, tsconfig include, explicit `isolate: true`) is outside the brief's file list. The change is sound: it removes the Vite configLoader warning and vitest's isolate hint, and the comment's reason checks out (fake-providers installs a global undici dispatc
- Flaky invitations.test.ts: 1 failure in 11 full server runs, with 9 tests getting 500 on POST /v1/orgs/acme/invitations. The report suspects nodemailer's c-ares DNS resolution of localhost, but this is unproven. Consider SMTP_URL=smtp://127.0.0.1:1025 in tests and logging 500s in the test app. This
- The report's commit trailer says Claude Opus 5.5 rather than the attribution given for this session. Cosmetic.
- First CI run and the by-hand dashboard smoke run remain open until PR time.

### Final

- guard drops Better Auth's sliding-renewal Set-Cookie on /v1 calls (dashboard must call /api/auth/get-session).
- device approve page should show client_name and request time (RFC 8628 §5.4 phishing).
- private key sent with bad keyId/algorithm gets generic 422 and no audit row (spec 5.6); run looksPrivate before ZodPipe.
- reset-password awaits SMTP only for known emails (timing); don't await.
- two parallel invites to the same email can both insert (no unique pending invite).
- an admin can't lower their own role without an owner.
- CI tokens vanish by cascade on project delete; audit rows show tokenId null (documented).
- dashboard errorCallbackURL and empty NEXT_PUBLIC_OTA_API_URL handling; OpenAPI per-route security.
- spec §5.1 still quotes the old "add a password from settings" email copy; update the spec text.
- RLS-only writes by row id remain in invitation resend/revoke, key retire and catalog writes (follow-up to finding 5).
- device approve — 429-refused attempts still count against the shared per-IP key, so one user over their own limit can exhaust the NAT's IP budget (skip IP increment when user key is over, or refund refused attempts).
- pre-takeover cleanup race — a legacy squatter's in-flight Google sign-in can insert a session just after the removal commits (needs an old squatter row; new ones can't be created).
- spec §5.1 should record that an unverified provider email creates no user.
- dashboard social sign-in passes no errorCallbackURL, so email_not_verified/account_not_linked land on Better Auth's /api/auth/error page.
