# Two-factor authentication (build A) — design

**Status:** agreed with the user on 2026-12-28 in conversation.
**Branch:** `two-factor`.

## Intent

Make 2FA work the way people already know from GitHub, Google and Slack:
- offered at sign-up, but skippable;
- a reminder banner until it's set up;
- asked at every sign-in once it's on, except on a device you chose to trust for 30 days.

Organizations that want it can make 2FA mandatory for every member. This is the first of four builds:
- A: 2FA
- B: release rules
- C: managed signing
- D: recovery keys

The server already has most of it, from Phase 2 backend core: authenticator codes and backup codes through Better Auth's `twoFactor` plugin, a code asked on password and Google/GitHub sign-in, rate limits and security events. What's missing:
- the screens;
- the sign-up prompt and the banner;
- trusted devices, which are deliberately off today;
- sign-up of Google/GitHub-only users;
- the organization rule.

## Goals

1. **Methods:** an authenticator app (TOTP: Google Authenticator, Microsoft Authenticator, Authy, 1Password), plus **10 single-use backup codes**.
2. **Account security page** `/account/security`, which lets the user:
   - set up 2FA: QR code, the key as text, confirm one code, then the 10 backup codes to copy or download, with an "I saved them" checkbox before finishing;
   - create new backup codes, which replace the old ones;
   - turn 2FA off;
   - forget trusted devices.
3. **Sign-up prompt:** the first time a new account is signed in, a page asks "Protect your account with two-factor authentication" with **Set up now** and **Skip for now**. It's shown once per account.
4. **Reminder banner:** on every signed-in dashboard page while 2FA is off, "Two-factor authentication is off. Set it up →". Closing it (×) hides it for 7 days in that browser.
5. **Trust this device for 30 days:**
   - a checkbox on the code screen; with it ticked, sign-ins in that browser skip the code;
   - the password, or Google/GitHub, is still required;
   - it applies to password sign-in and to Google/GitHub sign-in alike;
   - trust ends when 2FA is turned off, the password is changed or reset, or "Forget trusted devices" is used.
6. **Org setting "Require 2FA for all members"** (owner only):
   - it can only be turned on by an owner who has 2FA on;
   - while it's on, a member without 2FA (signed in or using a CLI token) gets `403 two_factor_required` on that organization's routes, except leaving the organization;
   - the dashboard shows "<Org> requires two-factor authentication" with a link to set it up;
   - the CLI prints the same message with the link;
   - CI tokens aren't people and aren't affected;
   - the team page shows each member's 2FA status to admins and owners.
7. **CLI login** keeps going through the browser (device flow), so it gets 2FA, and trusted devices, with no CLI change beyond the `two_factor_required` message.
8. **Records:**
   - security events for enabled, disabled, backup codes regenerated, and trusted devices forgotten;
   - an audit row `org.require_two_factor_changed` when the org setting changes.

## Non-goals

- Passkeys and SMS or email codes (later).
- 2FA when approving releases (the user decided not to).
- An admin resetting another user's 2FA, or account recovery through support. A user who loses both the phone and the backup codes is stuck until that exists; the backup-codes step warns them.
- Removing members who lack 2FA. They're blocked instead, which is reversible.

## Anti-goals

- A trusted device must never skip the password. It only skips the code.
- A Google/GitHub sign-in must never be weaker than password sign-in.
- The TOTP secret and the backup codes must never show up in logs, events or audit rows. They're shown to the user only at setup or regeneration.

## Approaches considered

1. **Use Better Auth's `twoFactor` plugin and its trusted-device cookie, extended in our `accountSecurity` plugin (chosen).** The plugin already stores secrets and backup codes, verifies codes, and manages a signed `trust_device` cookie backed by a verification row. We add:
   - the same trust check on the Google/GitHub path, which our plugin owns;
   - revoking trust on password change and reset;
   - the org rule in `AuthzGuard`.
2. **Write our own TOTP and trust storage.** This duplicates working, tested code. Rejected.
3. **Keep trusted devices off.** That's today's behaviour, but the user asked for "trust this device for 30 days" like other apps. Rejected.

## Decisions

- **Trusted devices:**
  - we turn off our rule that ignores `trustDevice` (`accountSecurity` currently forces it to `false`);
  - trust lasts 30 days from the last sign-in on that device, because Better Auth renews the cookie on each sign-in that uses it, the way Google does. (My call.)
  - "Forget trusted devices" deletes the user's `trust-device-*` verification rows;
  - a password change or reset does the same.
- **Google/GitHub path:** before turning a social sign-in into a pending one, check the `trust_device` cookie the way the plugin does: a signed cookie, the HMAC of `userId!identifier` with the auth secret, and a live verification row for that user. If it's trusted, the sign-in completes and the cookie is renewed.
- **Google/GitHub-only users can set up 2FA:** `twoFactor({ allowPasswordless: true })`, so `enable` and `disable` don't need a password. They're still protected by the existing 15-minute recent-sign-in rule on those routes.
- **Prompt shown once:** a nullable `two_factor_prompted_at` column on `user`, exposed in `/v1/me` as `twoFactorPrompted`. `POST /v1/me/two-factor-prompt` sets it. The root page sends a signed-in user to `/setup-2fa` when 2FA is off and `twoFactorPrompted` is false, keeping any pending `next` (for example an invitation link).
- **Banner hide:** `localStorage['ota.2faBannerHiddenUntil']`, 7 days. (My call.)
- **Org setting:**
  - `organizations.require_two_factor boolean not null default false`;
  - shown in `GET /v1/orgs/:org` as `requireTwoFactor`;
  - set by `PATCH /v1/orgs/:org/security {requireTwoFactor}` under a new owner-only permission `org.security`, which needs a session and a sign-in within the last 15 minutes;
  - turning it on without your own 2FA gives `409 two_factor_needed_first`.
- **Enforcement point:** `AuthzGuard`, after resolving the org for a session or personal-token principal. If the org requires 2FA and the user's `two_factor_enabled` is false, every permission except `member.leave` gets `ApiError('two_factor_required', 403, …)`. Non-org routes (`/v1/me`, account security) stay open so the user can fix it.
- **Member list:** `GET /v1/orgs/:org/members` adds `twoFactorEnabled` only when the caller is an admin or owner. (My call, as GitHub shows it to owners.)
- **QR code:** rendered in the browser from the `otpauth://` URI with the `qrcode` npm package. The URI never leaves the browser apart from the existing Better Auth call.

## Left to the builder

The screens' copy and layout, following the existing dashboard style (`components/ui.tsx`); test names; and how the setup steps are split into components.
