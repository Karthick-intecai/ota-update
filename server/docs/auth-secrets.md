# Secrets the auth library stores

Spec §5.1 ("Secrets the auth library stores") and anti-goal 3: no secret is stored in a readable
form unless it is listed here as an accepted exception, with its lifetime. This page records what
**Better Auth 1.7.32** (pinned exactly in `server/package.json`) stores with our configuration in
`server/src/auth/auth.ts`, checked against its source. Re-check it whenever the version changes.

Values are classed as **hashed**, **encrypted**, **not stored**, or an **accepted exception**.

## Email and password (Task 4)

| Value                    | Where                                                                                     | How it is stored                                                                                                                                                                                                                                                                               | Lifetime                                                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password                 | `account.password` (provider `credential`)                                                | **Hashed**: argon2id, 19 MiB, 2 passes, 1 thread (`src/auth/password.ts`). Test: `auth-password.test.ts` checks the `$argon2id$v=19$m=19456,t=2,p=1$` prefix and that no `user`/`account` column holds the password.                                                                           | Until changed or reset                                                                                                                                                                                                    |
| Email verification token | Nowhere                                                                                   | **Not stored**: an HS256 JWT signed with the server secret (from `OTA_SECRET_KEY`), carrying the email and user ID. Test: no `verification` row holds the token from the emailed link.                                                                                                         | 24 hours (`emailVerification.expiresIn`)                                                                                                                                                                                  |
| Password reset token     | `verification.identifier` (`reset-password:<token>`), `verification.value` is the user ID | **Hashed**: `verification.storeIdentifier: 'hashed'` stores the SHA-256 (base64url) of the identifier. Test: no `verification` row holds the token from the emailed link, and the row is gone after use.                                                                                       | 1 hour, single-use: consumed in the same transaction that sets the new password; every session of the user is revoked                                                                                                     |
| Session token            | `session.token`                                                                           | **Accepted exception: stored in plain form.** 1.7.32 has no option to hash it: it looks sessions up by the raw token. The cookie holds the token plus an HMAC-SHA256 signature made with the server secret, so a token read from the database still needs the secret to become a valid cookie. | 7 days, sliding (extended at most once a day when used). Deleted on sign-out, on revocation and on password reset. No cookie cache (`session.cookieCache` stays off), so a deleted session fails on the very next request |

### Accepted exceptions (Task 4)

1. **Session tokens in plain form** — 7 days at most (sliding), deleted on sign-out, revocation
   and password reset. Mitigations: the cookie also needs an HMAC signature made with
   `OTA_SECRET_KEY`; the server connects as `ota_app`, which cannot bypass row-level security and
   owns no tables; the cookie is HTTP-only and `SameSite=Lax`.
2. **Email verification links are not single-use** — the token is a signed JWT, valid for 24
   hours. Using it again does nothing: the email is already verified. It grants no session (no
   `autoSignInAfterVerification`).

## Social sign-in (Task 5)

| Value                                       | Where                                                                     | 1.7.32 default                                                                                                                                                                                                                                                                                                     | Our rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google/GitHub access, refresh and ID tokens | `account.access_token`, `refresh_token`, `id_token`                       | Plain text. `account.encryptOAuthTokens: true` encrypts only the access and refresh tokens: `oauth2/link-account.mjs` writes `idToken: account.idToken` as-is on every path (lines 82, 199, 247 and 309)                                                                                                           | **Not stored**: we only need the identity at sign-in. `encryptOAuthTokens` is not enough, so `databaseHooks.account.create.before` and `databaseHooks.account.update.before` return `{ data: { accessToken: null, refreshToken: null, idToken: null } }` (Better Auth merges `data` over the row it writes). Test: `auth-oauth.test.ts` "no account row keeps a provider access, refresh or ID token": after a Google link, a second Google sign-in (account update), a GitHub link and an ID-token sign-in with a client-supplied access token, every `account` row has all three columns null, and no column holds any token the fake providers issued (access, refresh, signed ID token)                                              |
| Account cookie                              | A browser cookie, not the database                                        | `account.storeAccountCookie` puts the linked account, tokens included, in a cookie. 1.7.32 turns it on only when no database is configured (`context/create-context.mjs` line 55)                                                                                                                                  | **Not stored**: `account.storeAccountCookie` stays off (we always configure a database and never set it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| OAuth `state` and PKCE code verifier        | `verification` row (database state strategy, the default with a database) | Identifier = `auth-state:<state>`: **hashed** by `storeIdentifier: 'hashed'`. Value = JSON with the PKCE code verifier, the callback URLs **and a copy of the raw state** (`oauthState`, `state.mjs` `generateGenericState`), in plain form. The browser holds the state in a cookie signed with the server secret | **Accepted exception (confirmed in Task 5)**: the value, with the PKCE code verifier and the state, in plain form, for 10 minutes at most, single-use (deleted at the callback). Useless on its own: completing the flow also needs the signed `state` cookie (HMAC with `OTA_SECRET_KEY`) and the provider's single-use authorization code. Test: `auth-oauth.test.ts` "the OAuth state is stored hashed, deleted at the callback, and cannot be replayed": between `/api/auth/sign-in/social` and the callback there is one `verification` row whose identifier does not contain the raw `state`; after the callback the row is gone, and replaying the same callback URL redirects with `error=state_mismatch` and creates no session |

### Accepted exceptions (Task 5)

3. **OAuth `state` and PKCE code verifier in plain form** in the `verification` row's value — 10
   minutes at most, deleted at the callback. Mitigations: the identifier is hashed; finishing the
   flow also needs the signed `state` cookie and the provider's single-use authorization code.

### Linking and the pre-takeover guard (spec 5.1)

- No provider is trusted by name (`accountLinking.trustedProviders: []`), so Google or GitHub links
  to the user with the same email only when the provider reports the email verified. Test: an
  unverified Google email matching a user redirects with `error=account_not_linked`.
- A Google or GitHub sign-in never creates a user for an email the provider did not verify:
  `user.validateUserInfo` (`refuseUnverifiedProviderSignUp`, `src/auth/pre-takeover.ts`) refuses
  it, so the redirect sign-in ends with `error=email_not_verified` and an ID-token sign-in is 403.
  Such a user would hold an account of whoever signed in under someone else's email, and become
  theirs once the email's owner reset its password or followed the verification link (final
  review, finding 1). Tests: an unverified first Google, GitHub and ID-token sign-in each create
  no user and no session.
- Defense in depth for users created that way before: when an unverified user's email is proved
  by a password reset (`emailAndPassword.onPasswordReset`) or the verification link
  (`emailVerification.beforeEmailVerification`), `removeUnprovenProviderSignIns` deletes every
  provider account of the user and every session, and records
  `account.unverified_password_removed` with `details.proof` (`password.reset` or
  `email.verified`) and `details.removed`, in one transaction; the password stays. Tests: a
  squatter's Google account stops working after the victim resets the password and verifies, and
  after the victim only follows the verification link.
- `requireLocalEmailVerified: false` lets a verified provider link to an unverified user: one
  made by a password sign-up, or by a Google or GitHub sign-in whose email the provider did not
  verify. Before the account is written, `databaseHooks.account.create.before` calls
  `removeUnverifiedSignIns` (`src/auth/pre-takeover.ts`): in one transaction it deletes **every**
  account the unverified user had (the password and any provider account), deletes every session
  of the user and records the security event `account.unverified_password_removed` with
  `details.removed` (the removed providers) through `recordSecurityEvent`, which also mirrors it
  into the user's organizations. Better Auth then marks the email verified and creates the new
  session. Tests: a verified Google sign-in over an unverified password sign-up; a verified
  GitHub sign-in over a user an unverified Google sign-in created before those were refused
  (seeded; the Google account and its session stop working).
- The guard first checks, through Better Auth's current adapter (`getCurrentAdapter`), whether
  the user is unverified and has any account. On a first sign-up the user and account are
  created in one Better Auth transaction, and this check runs on that transaction's connection
  and says no, so a sign-up never holds two pooled connections at once. The pool itself is
  bounded (`createDb`: 10 connections, a 10 s wait for one, then an error instead of a hang).
  Test: 12 parallel first-time Google sign-ins against a pool of 2.
- A password sign-up for an email that already has a user answers like a new sign-up (Better
  Auth's generic duplicate response) and attaches nothing. When that user has no password
  (Google or GitHub only), `onExistingUserSignUp` emails "to sign in, use Google/GitHub; to use a
  password as well, choose one with Forgot password" with a link to the dashboard's
  forgot-password page (there is no settings page to add one; a reset gives a verified user a
  password). Test: password sign-up over a Google user.
- `mountAuth` sets `X-Forwarded-For` to the address Fastify resolved (`OTA_TRUST_PROXY`), so the
  IP Better Auth records (sessions, the security event) is never one the client claims.

## Two-factor (Task 6)

| Value                 | Where                                                                                           | How it is stored                                                                                                                                                                                                                                  | Lifetime                                                |
| --------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| TOTP secret           | `two_factor.secret`                                                                             | **Encrypted** with the server secret (`symmetricEncrypt`, key from `OTA_SECRET_KEY`). Test: `auth-2fa.test.ts` "the two_factor row holds neither the TOTP secret nor any backup code in plain form" (neither the base32 secret nor its raw bytes) | Until two-factor is disabled                            |
| Backup codes          | `two_factor.backup_codes`                                                                       | **Encrypted** by default (`storeBackupCodes: 'encrypted'`, `plugins/two-factor/index.mjs` line 61). Same test: the column contains none of the 10 backup codes returned when two-factor is enabled                                                | Single-use each; replaced when new codes are generated  |
| Pending sign-in       | `verification` row `2fa-<random>` (value: the user ID) and its attempt counter `2fa-attempts-…` | Identifier **hashed** (`verification.storeIdentifier: 'hashed'`); the value is a user ID, not a credential. The browser holds the identifier in the `two_factor` cookie, signed with the server secret                                            | 10 minutes, deleted when the code completes the sign-in |
| Trusted-device cookie | Not issued                                                                                      | **Not stored**: `accountSecurity` (`src/auth/account-security.ts`) forces `trustDevice: false` on the verify routes, so every sign-in asks for the code. Test: "trust this device is ignored"                                                     | —                                                       |

- Once two-factor is on, every sign-in method asks for the code (spec 5.1): the twoFactor plugin
  does it for password sign-in; `accountSecurity` turns a Google or GitHub sign-in (redirect
  callback or ID token) into the same pending sign-in, removing the session the provider sign-in
  created.
- The verify routes are limited like password sign-in (5 failures per minute per IP and per the
  pending user's email, then lockout), keyed by the email of the pending sign-in read from the
  signed `two_factor` cookie (`pendingSignInEmail`).

## Not secrets, for completeness

- `rate_limit_hits.key` holds the client IP and normalized email (`ip:…`, `email:…`) in plain form:
  needed to match them, and neither is a credential.
- `session.ip_address` and `session.user_agent`: shown to the user in their session list.
