# Two-Factor Authentication (Build A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 2FA that works the way other apps do it:
- set it up at sign-up or skip it, with a reminder banner until it's on;
- asked at every sign-in, except on a device trusted for 30 days;
- an account security page;
- an owner-only org setting "Require 2FA for all members".

**Architecture:** Server pieces stay on Better Auth's `twoFactor` plugin; our `accountSecurity` plugin gets:
- trusted devices, which are deliberately off today;
- trust on the Google/GitHub path;
- revoking trust.

The org rule is checked in `AuthzGuard` after the org resolves. Dashboard:
- the screens use the existing `authClient.twoFactor.*`;
- `RequireSession` sends new accounts to the prompt and shows the banner;
- `OrgLayout` shows the "requires 2FA" panel.

The CLI needs no change: it prints the server's message, which carries the link.

**Tech Stack:** NestJS + Fastify, Better Auth 1.7.32, Drizzle + Postgres (RLS), Next.js 16, Vitest, Testing Library, `qrcode` (new dashboard dependency).

**Spec:** `docs/superpowers/specs/2026-12-28-two-factor-design.md`

## Global Constraints

- 10 single-use backup codes, TOTP issuer `OTA` (unchanged).
- Trusted device lasts **30 days** (`trustDeviceMaxAge` 2592000 s, Better Auth default), renewed on each sign-in that uses it. It skips only the code, never the password.
- Trust ends when 2FA is turned off (the plugin already does this), on password change, on password reset, and on "Forget trusted devices".
- The banner text is "Two-factor authentication is off." with a link "Set it up". Closing it hides it for 7 days (`localStorage['ota.2faBannerHiddenUntil']`, ms timestamp).
- The prompt page `/setup-2fa` has the heading "Protect your account with two-factor authentication" and the buttons "Set up now" and "Skip for now". It's shown once per account.
- The account page is `/account/security`.
- Error code `two_factor_required`, status 403, message `` `${org.name} requires two-factor authentication. Set it up at ${dashboardUrl}/account/security.` ``
- Error code `two_factor_needed_first`, status 409, message "Turn on two-factor authentication for your own account first."
- New permission `org.security`: owner only, session only, needs a sign-in within the last 15 minutes.
- Audit action `org.require_two_factor_changed`, details `{ requireTwoFactor: boolean }`.
- Security event actions: `two_factor.backup_codes_regenerated` and `two_factor.trusted_devices_forgotten` (added to `SecurityEvent['action']`).
- The TOTP secret, the URI and the backup codes must never be logged or written to events or audit rows.
- Don't run prettier on `server/drizzle/`.

## Review Focus

1. **A Google/GitHub sign-in with a trust cookie for a different user** must still ask for the code. The HMAC covers the userId. (Test in Task 2.)
2. **A trusted device after a password reset** must ask for the code again. (Test in Task 1.)
3. **A personal (CLI) token of a member without 2FA** in an org that requires it gets `two_factor_required`; a CI token of that org works. (Test in Task 4.)
4. **A member without 2FA** can still leave the org and use `/v1/me`; the dashboard shows the panel, not a broken page. (Tests in Tasks 4 and 7.)
5. **Skip on the prompt** never shows it again, including in a new browser, because the flag is on the server. (Tests in Tasks 3 and 6.)

---

### Task 1: Trusted devices on password sign-in, and revoking them

**Files:**
- Modify: `server/src/auth/account-security.ts`: drop the `trustDevice: false` override; add the `/change-password` revoke and the `/two-factor/generate-backup-codes` event.
- Modify: `server/src/auth/auth.ts`: `onPasswordReset` also calls `forgetTrustedDevices`.
- Create: `server/src/auth/trusted-devices.ts`.
- Create: `server/src/me/trusted-devices.controller.ts` (register it in the module that holds `SecurityController`).
- Modify: `server/src/security/security-events.ts`: the two new actions.
- Test: `server/test/auth-2fa.test.ts`.

**Interfaces:**
- Produces:
  - `forgetTrustedDevices(db: Db, userId: string): Promise<number>`: deletes the `verification` rows with `value = userId` and `identifier LIKE 'trust-device-%'`, and returns how many.
  - `isTrustedDevice(ctx, userId): Promise<boolean>`, used by Task 2.
  - `POST /v1/me/trusted-devices/forget` (`@Requires('session.manage')`): 200 `{ forgotten: number }`, and records `two_factor.trusted_devices_forgotten`.

- [ ] **Step 1: Write the failing tests.** Replace the test `"trust this device" is ignored…` with:
  - `trust this device: the next password sign-in in that browser skips the code`: verify the TOTP with `trustDevice: true` and expect a non-empty `trust_device` cookie. Sign in again sending that cookie and expect 200 with a `session_token` cookie and no `twoFactorRedirect`.
  - `without the trust cookie the code is asked again`.
  - `a password reset forgets trusted devices`: reset through Mailpit (as the existing reset tests do), then sign in with the old trust cookie and expect `twoFactorRedirect: true`.
  - `changing the password forgets trusted devices`.
  - `POST /v1/me/trusted-devices/forget answers { forgotten: 1 } and the next sign-in asks for the code; the event two_factor.trusted_devices_forgotten is recorded`.
  - `generating new backup codes records two_factor.backup_codes_regenerated with no codes in details`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/server test -- auth-2fa`. Expected: the new tests FAIL. The trust tests fail because the cookie is empty today.
- [ ] **Step 3: Implement.** Remove the `trustDevice: false` return in the before-hook. Write `trusted-devices.ts`. Call `forgetTrustedDevices` in the `/change-password` after-branch (on success) and in `onPasswordReset`. Add the controller and the two event actions.
- [ ] **Step 4: Run and see them pass.** Run `pnpm --filter @ota/server test -- auth-2fa`. Expected: all PASS.
- [ ] **Step 5: Commit.** Message: `feat(server): trust this device for 30 days, forgotten on password change and reset`.

### Task 2: Trusted devices on Google/GitHub sign-in

**Files:**
- Modify: `server/src/auth/trusted-devices.ts`: `isTrustedDevice`, plus `renewTrustedDevice(ctx, userId)`.
- Modify: `server/src/auth/account-security.ts`: the SOCIAL_SIGN_IN branch.
- Test: `server/test/auth-2fa.test.ts`.

**Interfaces:**
- Consumes: Task 1's file.
- Produces:
  - `isTrustedDevice(ctx, userId: string): Promise<boolean>`: reads the signed `trust_device` cookie (`ctx.getSignedCookie(ctx.context.createAuthCookie('trust_device', { maxAge: 2592000 }).name, ctx.context.secret)`), splits it as `token!identifier`, checks `token === HMAC-SHA256-base64urlnopad(secret, userId + '!' + identifier)`, and needs a live verification row with `value = userId`. This is the same check as Better Auth's `readSignInTwoFactorState`; import `createHMAC` from `@better-auth/utils/hmac`, the same as the plugin.
  - `renewTrustedDevice`: deletes the old row, makes a new `trust-device-<32 random>` row and signed cookie, the same as the plugin's after-hook.

- [ ] **Step 1: Write the failing tests.**
  - `a Google sign-in from a trusted browser skips the code`: get the trust cookie with a password sign-in and `trustDevice`, then do a Google sign-in with that cookie. Expect a session, no redirect to `/two-factor`, and the event `signin.succeeded`.
  - `a trust cookie of another user does not skip the code on Google sign-in` (Review Focus 1).
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/server test -- auth-2fa`. Expected: FAIL, because the code is asked.
- [ ] **Step 3: Implement.** In the SOCIAL_SIGN_IN branch, when `twoFactorEnabled` and `await isTrustedDevice(ctx, user.id)`: call `renewTrustedDevice`, record `signin.succeeded`, and return without turning the sign-in into a pending one.
- [ ] **Step 4: Run and see them pass.** Expected: PASS, and the existing Google 2FA tests still pass.
- [ ] **Step 5: Commit.** Message: `feat(server): trusted devices skip the code on Google and GitHub sign-in too`.

### Task 3: Google/GitHub-only users can set up 2FA; the prompt flag

**Files:**
- Modify: `server/src/auth/auth.ts` → `twoFactor({ issuer: 'OTA', allowPasswordless: true })`.
- Modify: `server/src/db/schema/auth.ts`: on `user`, add `twoFactorPromptedAt: timestamp('two_factor_prompted_at', { withTimezone: true })` (nullable).
- Create: the migration, with `cd server && npx drizzle-kit generate --name two_factor_prompt`.
- Modify: `server/src/me/me.controller.ts`: `MeResponse.user.twoFactorPrompted: boolean`, and `POST /v1/me/two-factor-prompt` (`@Requires('user.self')`, 204, sets `now()` when still null).
- Test: `server/test/auth-2fa.test.ts` (passwordless), `server/test/orgs.test.ts` or a new `server/test/me.test.ts` (the prompt flag).

- [ ] **Step 1: Write the failing tests.**
  - `a Google-only user can enable two-factor without a password`: `POST /api/auth/two-factor/enable` with body `{}` and a fresh session gives 200 and a `totpURI`.
  - `/v1/me shows twoFactorPrompted false, then true after POST /v1/me/two-factor-prompt; a second POST keeps the first time` (Review Focus 5: the flag is on the server).
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/server test -- auth-2fa me`. Expected: FAIL.
- [ ] **Step 3: Implement.** Make the option change, the column and migration, and the route.
- [ ] **Step 4: Run and see them pass.** Expected: PASS, and `pnpm --filter @ota/server typecheck` exits 0.
- [ ] **Step 5: Commit.** Message: `feat(server): two-factor for Google/GitHub-only users, and a once-per-account prompt flag`.

### Task 4: Org setting "Require 2FA for all members"

**Files:**
- Modify: `server/src/db/schema/tenancy.ts`: `organizations.requireTwoFactor: boolean('require_two_factor').notNull().default(false)`, plus the migration (`--name org_require_two_factor`).
- Modify: `server/src/authz/permissions.ts`: `'org.security'` in `OWNER`, `SESSION_ONLY` and `NEEDS_FRESH`.
- Modify: `server/src/authz/principal.ts`: session and pat principals get `twoFactorEnabled: boolean`. `RequestContext['org']` gets `name?: string` and `requireTwoFactor?: boolean`.
- Modify: `server/src/authz/authz.guard.ts`:
  - fill those fields (the session's `found.user.twoFactorEnabled`; for a pat, read the user row; for the org, `resolveMembership` also returns `name` and `requireTwoFactor`);
  - after `resolveOrg`, if `org.requireTwoFactor && principal.kind !== 'ci' && !principal.twoFactorEnabled && requirement.permission !== 'member.leave'`, throw `ApiError('two_factor_required', 403, <Global Constraints message>)`, with `dashboardUrl` from the app config the auth module uses.
- Modify: `server/src/orgs/orgs.controller.ts` + `orgs.service.ts`:
  - `OrgView.requireTwoFactor`;
  - `PATCH /v1/orgs/:org/security` with body `{ requireTwoFactor: boolean }` (zod strict), `@Requires('org.security')`;
  - if turning it on while the caller has `twoFactorEnabled` false, answer 409 `two_factor_needed_first`;
  - the audit row `org.require_two_factor_changed`.
- Modify: the members listing in `orgs.service.ts`: add `twoFactorEnabled` to each member only when `ctx.org.role` is `admin` or `owner`.
- Test: `server/test/org-two-factor.test.ts` (new), `server/test/permissions.test.ts`.

- [ ] **Step 1: Write the failing tests** in `org-two-factor.test.ts`:
  - `an owner without 2FA cannot turn it on: 409 two_factor_needed_first`;
  - `an owner with 2FA turns it on; GET /v1/orgs/:org shows requireTwoFactor true; one audit row with { requireTwoFactor: true }`;
  - `an admin gets 403 forbidden on PATCH …/security`;
  - `a session older than 15 minutes gets 403 reauth_required` (`ageSessions`);
  - `a developer without 2FA gets 403 two_factor_required on GET /v1/orgs/:org and on the members list; the message names the org and ends with /account/security.`;
  - `that developer can still DELETE their own membership (leave) and GET /v1/me` (Review Focus 4);
  - `a personal token of that developer gets two_factor_required; a CI token of the org still reads` (Review Focus 3);
  - `after the developer enables 2FA, the same request is 200`;
  - `the members list shows twoFactorEnabled to an owner and omits it for a developer`.

  In `permissions.test.ts`: `org.security` is owner only, session only, and needs a fresh session.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/server test -- org-two-factor permissions`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema, migration, permission, guard, route and member field.
- [ ] **Step 4: Run and see them pass.** Run the same command, then the full `pnpm --filter @ota/server test` to a log file in the workspace. Expected: all PASS.
- [ ] **Step 5: Commit.** Message: `feat(server): organizations can require two-factor for every member`.

### Task 5: Dashboard account security page

**Files:**
- Modify: `dashboard/package.json`: add `qrcode` and `@types/qrcode`.
- Modify: `dashboard/lib/session.tsx`: `Me.user` gains `emailVerified: boolean`, `twoFactorEnabled: boolean`, `twoFactorPrompted: boolean`.
- Create: `dashboard/app/account/security/page.tsx` (inside `RequireSession`, with a small header linking back to `/`).
- Create: `dashboard/components/two-factor-setup.tsx` (the setup steps).
- Modify: `dashboard/test/fixtures.ts` and the mocks in `test/setup-mocks.ts` as needed.
- Test: `dashboard/test/account-security.test.tsx` (new).

**Interfaces:**
- Consumes:
  - `authClient.twoFactor.enable({ password? })` returns `{ totpURI, backupCodes }`;
  - `verifyTotp({ code })`;
  - `generateBackupCodes({ password? })` returns `{ backupCodes }`;
  - `disable({ password? })`;
  - `api('/v1/me/trusted-devices/forget', { method: 'POST' })`.
- A `reauth_required` answer shows "For your security, sign in again to change two-factor settings." with a link to `signInPath('/account/security')`.

- [ ] **Step 1: Write the failing tests:**
  - `2FA off: shows "Off" and a "Set up two-factor" button`;
  - `setup: shows a QR image and the key text, confirming a 6-digit code shows 10 backup codes, Finish is disabled until "I saved these codes" is ticked`;
  - `a wrong code shows the server's error and stays on the code step`;
  - `2FA on: shows "On", "Create new backup codes" shows 10 new codes, "Turn off" asks to confirm then calls disable`;
  - `"Forget trusted devices" calls the API and says "Forgot 2 devices."`;
  - `reauth_required shows the sign-in-again link`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/dashboard test -- account-security`. Expected: FAIL, because the module doesn't exist yet.
- [ ] **Step 3: Implement** the page and component, following `components/ui.tsx`. Make the QR with `QRCode.toDataURL(totpURI)` into an `<img alt="QR code for your authenticator app">`. Add a key "Download codes" (a text file `ota-backup-codes.txt` from a Blob) and a "Copy" button.
- [ ] **Step 4: Run and see them pass.** Run the same command, plus `pnpm --filter @ota/dashboard typecheck` and `lint`. Expected: PASS, exit 0.
- [ ] **Step 5: Commit.** Message: `feat(dashboard): account security page: set up 2FA, backup codes, trusted devices`.

### Task 6: Sign-up prompt, reminder banner, trust checkbox

**Files:**
- Create: `dashboard/app/setup-2fa/page.tsx`.
- Create: `dashboard/components/two-factor-banner.tsx`.
- Modify: `dashboard/lib/session.tsx`:
  - in `RequireSession`, after `/v1/me`, when `!twoFactorEnabled && !twoFactorPrompted`, call `router.replace('/setup-2fa?next=' + encodeURIComponent(pathname))`;
  - render the banner above the children when `!twoFactorEnabled` and the path isn't `/account/security`.
- Modify: `dashboard/components/top-bar.tsx`: add an "Account" link to `/account/security`.
- Modify: `dashboard/app/(auth)/two-factor/page.tsx`: add the checkbox "Trust this device for 30 days", which sends `trustDevice: true` with the code. Carry `next` from the sign-in page: sign-in pushes `/two-factor?next=…`, and the page pushes `safeNext(next)` on success.
- Test: `dashboard/test/shell.test.tsx`, `dashboard/test/auth-pages.test.tsx`.

- [ ] **Step 1: Write the failing tests:**
  - `a new account (twoFactorPrompted false, 2FA off) is sent to /setup-2fa?next=<path>`;
  - `"Skip for now" posts /v1/me/two-factor-prompt and goes to next`;
  - `"Set up now" posts the prompt flag and goes to /account/security`;
  - `banner shows when 2FA is off, links to /account/security, × hides it and sets ota.2faBannerHiddenUntil about 7 days ahead; no banner when 2FA is on`;
  - `two-factor page: ticking "Trust this device for 30 days" sends trustDevice: true; success goes to next`;
  - `sign-in with twoFactorRedirect pushes /two-factor?next=%2Finvite%2Fx`.
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/dashboard test -- shell auth-pages`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.** Run the full `pnpm --filter @ota/dashboard test`, plus typecheck and lint. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(dashboard): 2FA prompt after sign-up, reminder banner, trust this device`.

### Task 7: Dashboard org setting and the "requires 2FA" panel

**Files:**
- Modify: `dashboard/app/o/[org]/settings/team/page.tsx`:
  - a "Security" section, visible to the owner, with a "Require two-factor authentication for all members" switch that calls `PATCH /v1/orgs/:org/security`;
  - a `two_factor_needed_first` answer shows the message and a link to `/account/security`;
  - a `reauth_required` answer shows the sign-in-again link;
  - a "2FA" column (On / Off) when the members carry `twoFactorEnabled`.
- Create: `dashboard/components/require-org-access.tsx`. Used in `app/o/[org]/layout.tsx` around the children: it calls `GET /v1/orgs/:org`; on `two_factor_required` it renders the server's message plus a "Set up two-factor" link to `/account/security` instead of the children.
- Test: `dashboard/test/team.test.tsx`, `dashboard/test/shell.test.tsx`.

- [ ] **Step 1: Write the failing tests:**
  - `owner sees the switch; turning it on PATCHes { requireTwoFactor: true }`;
  - `two_factor_needed_first shows the link to /account/security`;
  - `a developer does not see the Security section`;
  - `the 2FA column shows On/Off for each member when present`;
  - `org pages answer two_factor_required → the panel with the message and the setup link, and no page content` (Review Focus 4).
- [ ] **Step 2: Run and see them fail.** Run `pnpm --filter @ota/dashboard test -- team shell`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.** Run the full dashboard test suite, plus typecheck and lint. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(dashboard): require-2FA org setting and the setup panel for members without it`.

## Closing checks

- `pnpm test` at the repo root (turbo: server, dashboard, cli). Expected: all packages pass. The CLI is unchanged but runs against the server.
- `pnpm lint && pnpm typecheck`. Expected: exit 0.
- Manual smoke, added to `server/README.md` under "Manual smoke", on the local production stack (`infra/prod`, rebuild with `bash -c '. ./lib.sh && …'`):
  1. Sign up and see the prompt. Skip it and see the banner. Sign out and in again: no prompt.
  2. Set up 2FA (scan the QR with an authenticator app), save the codes, sign out, and sign in: the code is asked. Tick trust, then sign out and in: no code.
  3. Turn on "Require 2FA" as the owner. A developer without 2FA sees the panel, and `ota release` with their CLI token prints the message with the link.
