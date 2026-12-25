# @ota/server

The OTA platform API: NestJS on Fastify, Postgres, Better Auth at `/api/auth/*`. The design is in
`docs/superpowers/specs/2026-12-25-phase-2-backend-core-design.md`.

## Manual smoke: dashboard auth pages

The pages in `dashboard/` (sign-in, sign-up, verify-email, forgot/reset password, two-factor,
device approval, invitation, welcome) against a running server.

### Setup

```sh
docker compose -f infra/docker-compose.yml up -d --wait postgres s3 mail
bash scripts/setup-env.sh
pnpm --filter @ota/server db:setup
pnpm --filter @ota/server db:migrate
pnpm --filter @ota/server dev      # http://localhost:4000
pnpm --filter @ota/dashboard dev   # http://localhost:3000, in another terminal
```

Mail goes to Mailpit at http://localhost:8025. Google and GitHub buttons appear only when their
client ID and secret are set in `infra/.env`.

### Steps

1. **Sign up** at http://localhost:3000/sign-up with an email and a password of 10 or more
   characters. The page says to check your inbox.
2. **Verify:** open the "Verify your email address" message in Mailpit and click the link. It lands
   on `/verify-email?verified=1`, which says the email is verified.
3. **Sign in** at `/sign-in`. You land on `/`.
4. **Turn on two-factor.** No page does this yet. Sign in with curl, then enable it and confirm the
   first code within 15 minutes of that sign-in:

   ```sh
   jar=$(mktemp)
   H=(-H 'Origin: http://localhost:3000' -H 'content-type: application/json')
   curl -s -c "$jar" "${H[@]}" -d '{"email":"you@example.com","password":"your password"}' \
     http://localhost:4000/api/auth/sign-in/email
   curl -s -b "$jar" "${H[@]}" -d '{"password":"your password"}' \
     http://localhost:4000/api/auth/two-factor/enable
   # → {"totpURI":"otpauth://totp/OTA:…?secret=…","backupCodes":[…10 codes…]}
   # Add the totpURI to an authenticator app (or: oathtool --totp -b <secret>), then:
   curl -s -b "$jar" "${H[@]}" -d '{"code":"123456"}' \
     http://localhost:4000/api/auth/two-factor/verify-totp
   ```

5. **Sign out** (clear the site's cookies for localhost, or `POST /api/auth/sign-out` with the
   browser's cookie), then **sign in again**. Sign-in goes to `/two-factor`. Enter the
   authenticator code: you land on `/`. A wrong code shows "Invalid code" and stays.
6. **Backup code:** sign out and in again, then on `/two-factor` click "Use a backup code" and
   enter one of the codes from step 4. You land on `/`.
7. **Create an organization** at `/welcome`. The slug `api` shows "This slug is reserved."; a free
   slug creates it and goes to `/`. `GET /v1/me` lists it with role `owner`.
8. **Approve a device code:**

   ```sh
   curl -s -X POST http://localhost:4000/v1/device/code
   ```

   Open its `verification_uri_complete` (`http://localhost:3000/device?user_code=XXXX-XXXX`).
   The page shows the code. Click Approve: "Approved. You can go back to your terminal."
   `POST /v1/device/token` with the `device_code` then returns the `ota_pat_…` token once.

9. **Deny a device code:** get a new code as in step 8, open its `verification_uri_complete` and
   click Deny: "Denied. The terminal will not be signed in." `POST /v1/device/token` with that
   `device_code` answers 400 `{"error":"access_denied"}`, and Approve on the same link now says
   "No such code, or it has expired or been used."
10. **Server down:** stop the server (leave the dashboard running). On `/two-factor` enter any
    6-digit code and click Verify, and on `/sign-in` submit an email and password. Each page shows
    the browser's network error ("Failed to fetch" in Chrome) and its button can be pressed again.

### Last run

2026-12-25, macOS, local Docker (postgres, s3, mail), server and dashboard in dev mode. The steps
above were run in headless Google Chrome (driven by Playwright), with curl for steps 4, 8 and 9
(steps 9 and 10 in a second run, after the Task 14 review):

| Step                                         | Result                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1. Sign up, email typed with spaces, caps    | "Check your inbox at smoke-…@example.com"                                                            |
| 2. Mailpit verification link                 | landed on `/verify-email?verified=1`, "Your email is verified"                                       |
| 3. Password sign-in                          | `/`; `GET /v1/me` 200, `emailVerified: true`                                                         |
| 4. curl enable + verify-totp                 | 200 and 200; 10 backup codes                                                                         |
| 5. Sign in again, TOTP code on `/two-factor` | `/`; `GET /v1/me` 200, `twoFactorEnabled: true`. Wrong code: "Invalid code", stayed on `/two-factor` |
| 6. Backup code on `/two-factor`              | `/`; `GET /v1/me` 200                                                                                |
| 7. `/welcome`                                | slug `api`: "This slug is reserved."; then created, role `owner`                                     |
| 8. Device code approved on `/device`         | "Approved…"; `/v1/device/token` gave an `ota_pat_…` bearer token, 7776000 s                          |
| 9. Device code denied on `/device`           | "Denied…"; `/v1/device/token` 400 `access_denied`; Approve afterwards: "No such code…"               |
| 10. Server stopped                           | `/two-factor` and `/sign-in`: "Failed to fetch", button enabled again, no navigation                 |

The only responses of 400 or more were the expected ones: 401 for the wrong code, 422 for the
reserved slug, and a 404 for `/favicon.ico`, which the dashboard doesn't have yet; in the second
run, the 400 `access_denied` and the refused approve of step 9. Neither dev server logged an error
or warning.

**Still open: a run by a person.** No one has yet clicked through steps 1–10 in a visible browser.
The headless runs use the same pages, cookies and CORS path, but a person still has to repeat the
steps by hand (including the backup code in step 6 and the deny path in step 9) and record the
result here.
