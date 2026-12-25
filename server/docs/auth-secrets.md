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

## Social sign-in (Task 5 configures and tests these)

| Value                                       | Where                                                                     | 1.7.32 default                                                                                                                                                                               | Our rule                                                                                                                                                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google/GitHub access, refresh and ID tokens | `account.access_token`, `refresh_token`, `id_token`                       | Plain text, unless `account.encryptOAuthTokens: true` (XChaCha20-Poly1305 with the server secret)                                                                                            | **Not stored**: we only need the identity at sign-in. If the library insists on writing them, they are **encrypted** with `encryptOAuthTokens`. Task 5 tests that no `account` row holds the fake provider's token in plain form |
| OAuth `state`                               | `verification` row (database state strategy, the default with a database) | Identifier = the state: **hashed** by `storeIdentifier: 'hashed'`. Value = JSON with the PKCE code verifier and callback URLs, in plain form. The browser holds the state in a signed cookie | **Accepted exception** (for Task 5 to confirm): the PKCE code verifier in plain form, for 10 minutes, single-use (deleted at the callback); useless without the provider's authorization code                                    |

## Two-factor (Task 6 configures and tests these)

| Value        | Where                     | 1.7.32 behaviour                                                                                                     |
| ------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| TOTP secret  | `two_factor.secret`       | **Encrypted** with the server secret (`symmetricEncrypt`). Task 6 tests that the row does not hold the base32 secret |
| Backup codes | `two_factor.backup_codes` | **Encrypted** by default (`storeBackupCodes: 'encrypted'`)                                                           |

## Not secrets, for completeness

- `rate_limit_hits.key` holds the client IP and normalized email (`ip:…`, `email:…`) in plain form:
  needed to match them, and neither is a credential.
- `session.ip_address` and `session.user_agent`: shown to the user in their session list.
