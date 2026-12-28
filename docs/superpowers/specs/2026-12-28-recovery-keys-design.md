# Recovery keys — design (build D)

Date: 2026-12-28. Builds on managed signing (build C, PR #16).

## Intent

With managed signing, OTA's key safe holds every app's signing key. If that key is stolen (the key
safe or the server is breached) or lost (the key safe's storage is gone), phones in the field must
move to a new key **without an App Store / Play Store release**, and a thief holding the old key
must stop being able to push code. The organization's owner keeps an offline **recovery key** that
phones trust from their first build; it is used once per emergency to vouch for a new signing key.
It also means a customer is never locked in to OTA: with the recovery key they can vouch for a key
somewhere else.

## Decisions (from the user)

- One recovery set **per organization**, with **two holders** (owner and a co-owner), each holding
  one file. Either holder alone can do a recovery.
- Recovery keys are made on the holder's laptop and **never uploaded**; the server keeps only their
  public halves.
- An OTA update can never change the recovery keys: a new or replaced recovery set reaches phones
  only through the next store build.
- Expo signing certificates last **1 year**. Renewing needs a recovery file, and doubles as the
  "prove you still have it" check. Reminders start 2 months before expiry; if nobody renews, Expo
  updates pause (apps keep running what they have; nothing crashes).
- Every 6 months each holder proves they still have their file (`ota recovery check`); the dashboard
  reminds them. Signing a certificate or renewing also counts as a check.
- **One build** (React Native and Expo together).

## Goals

1. `ota recovery init` (owner): makes both holders' files, each encrypted with its holder's
   passphrase, registers the public halves, and refuses to finish until each passphrase is typed
   again and the owner confirms the files are stored off this laptop.
2. `ota recovery certify --app <slug>` (a holder): vouches for the app's current managed key
   (key certificate, serial 1 for the first). Needed once per app before building it with
   recovery protection; Expo apps need it to receive updates at all once built that way.
3. `ota recovery rotate --app <slug>` (a holder, the emergency): the key safe makes a new managed
   key, the holder vouches for it with the next serial, the server re-signs every committed
   release of the app with it and retires the old key. Phones accept the new key on their next
   check; React Native phones then refuse anything from a lower serial.
4. `ota recovery renew --app <slug>` (Expo): a new 1-year certificate for the same key.
5. `ota recovery check`: proves possession (signs a server challenge), records the date.
6. Device routes carry the key certificate (React Native) or certificate chain (Expo).
7. React Native engine (Android and iOS) verifies key certificates against embedded recovery keys
   and remembers the highest serial it accepted.
8. `ota init` prints the values to build with: recovery public keys (React Native) or the root
   certificate plus `codeSigningIncludeManifestResponseCertificateChain: true` (Expo).
9. Dashboard: organization settings → **Recovery keys** (holders, last check, check due), and each
   app's signing keys show "Protected by recovery key" / "Not certified" / Expo expiry.

## Non-goals

- Own-key ("customer") apps: unchanged; recovery covers managed keys only.
- Sending a new recovery set by OTA (forbidden by design).
- Automatic certificate renewal (needs the offline key by design).
- Production OpenBao (build 7b). Device runs of the new engine code (unit tests plus the
  existing stub-server tests; a device smoke is documented, not automated).

## Anti-goals

- A recovery private key ever reaching the server, a log, the repo, or an unencrypted file.
- A thief with the key safe (or the whole server) being able to mint a certificate phones accept.
- An OTA update changing what phones trust as recovery keys.
- Existing apps (built before this) breaking: they keep verifying exactly as today.

## Approaches considered

1. **Per-app recovery keys** — clean app transfers, but 2 files per app to keep and check.
   Rejected by the user for per-organization.
2. **Recovery key held by OTA in a second key safe** — no files for customers, but a server breach
   takes both keys; defeats the purpose.
3. **Chosen: offline per-organization recovery set, key certificates per app key.** React Native
   uses our own certificate format (Ed25519, with serial numbers phones enforce); Expo uses X.509
   chains that expo-updates 58 already validates (`CertificateChain.kt`).

## Design

### Recovery set (per organization)

Each holder file (`ota-recovery-<org>-holder<1|2>.json`, mode 0600) holds:
- an **Ed25519** private key (React Native), encrypted PKCS#8 PEM (AES-256-CBC, passphrase);
- an **RSA-2048** private key (Expo), encrypted the same way, plus its CA certificate:
  - holder 1: the **root** certificate — self-signed, `basicConstraints cA=true, pathLen=1`,
    `keyUsage keyCertSign, cRLSign` (critical), valid 30 years, CN `<org> OTA recovery root`;
  - holder 2: an **intermediate** — issued by the root, `cA=true, pathLen=0`, same key usage,
    valid 30 years, CN `<org> OTA recovery 2`.
The file also records `org`, `holder`, and `version: 1`.

Server table `recovery_keys` (per org, tenant-isolated): `holder` (1|2), `ed25519_public_key`
(raw base64), `certificate_pem` (root or intermediate), `status` active|retired, `last_checked_at`,
`created_by`, timestamps. One active set per org; `--replace` retires the old set (with a warning
that phones keep trusting the old set until a store build).

Permissions: registering or replacing the set — **owner**, recent sign-in. Certify, rotate, renew,
check — **owner or admin** (holders), recent sign-in for a session (personal tokens allowed, as for
keys). CI tokens: never.

### Key certificates (per managed app key)

`app_keys` gains `serial` (int, null until certified), `key_certificate` (React Native payload,
bytes), `key_certificate_signature` (base64), `certificate_chain_pem` (Expo: leaf, then the
intermediate when holder 2 signed), `certificate_not_after`, `certified_by_holder`.

**React Native payload** (exact UTF-8 bytes are what is signed):
`{"type":"otaKeyCertificate","appId":"<app public id>","keyId":"<keyId>","serial":<n>,"publicKey":"<raw ed25519 base64>"}`
signed with a holder's Ed25519 key.

**Expo leaf:** X.509 for the key safe's RSA public key, issued by the holder's CA certificate,
`keyUsage digitalSignature` and `extKeyUsage codeSigning` (both critical), `cA=false`, valid
1 year (server refuses more than 366 days), CN `<app slug> OTA signing (<keyId>)`, random
positive serial. The app's key serial is kept in `app_keys.serial` (Expo phones don't check it).

`POST …/apps/:app/keys/:id/certificate` uploads one. The server checks: the key is managed and
active; React Native — signature by an active holder key, `appId`/`keyId`/`publicKey` match,
`serial` = 1 for the app's first certificate, otherwise the current highest + 1 (a new key) or
equal (renewal of the same key); Expo — the chain validates to the org's active root with the
same rules as expo-updates' `CertificateChain.kt`, the leaf's public key is the key's, validity
≤ 366 days. It records `last_checked_at` for the signing holder.

### Emergency rotation

`ota recovery rotate --app <slug>`:
1. `POST keys {keyId: managed-<n>, custody: managed}` (key safe makes it).
2. The CLI fetches its public half, makes the certificate with serial = highest + 1, signs it with
   the holder's file, uploads it.
3. On a higher serial the server, after recording the certificate: re-signs every committed
   release of the app (description and rollback) with the new key through the key safe, checking
   each signature against the new public key; sets those releases' `key_id`; retires every other
   managed key of the app. Key safe failure part-way: 503, the certificate stays recorded, and
   repeating the upload (same certificate) resumes re-signing.
4. Prints how many releases were re-signed and that phones move on their next check.

`ota release` on a managed app signs with the app's **current** managed key (highest serial, then
newest), not the keyId written in `ota.json`, so developers need no change after a rotation.

### Device routes

- React Native: the JSON reply gains `keyCertificate: { payload, signature }` (base64) when the
  signing key has one.
- Expo: the multipart reply gains a `certificate_chain` part (leaf PEM, then the intermediate if
  any) when the signing key has one. Apps built without the chain setting ignore it.

### React Native engine (Android and iOS)

Config: `dev.ota.recoveryKeys` / `OTARecoveryKeys` — one or two raw Ed25519 keys, base64,
comma-separated. `dev.ota.publicKey` becomes optional when recovery keys are set.

Verification of a reply:
1. With `keyCertificate` and recovery keys configured: the certificate's signature must verify
   with one of the recovery keys; it must parse with `type` `otaKeyCertificate`, `appId` equal to
   the configured app id, and `serial` ≥ the highest serial accepted for this app. The manifest
   or rollback is then verified with the certificate's `publicKey`.
2. Otherwise: verified with the embedded `publicKey` as today, accepted only while the highest
   serial accepted is ≤ 1 (the embedded key counts as serial 1). No embedded key: rejected.
3. After a reply verifies, the engine stores the highest serial (per app id; it does not reset on
   a runtime version change).

Apps built before this (no recovery keys) behave exactly as today and ignore `keyCertificate`.

### Expo apps

Built with `codeSigningCertificate` = the org's **root** certificate (written by `ota init` to
`keys/ota-recovery-root.pem`), `codeSigningMetadata { keyid, alg: rsa-v1_5-sha256 }` and
`codeSigningIncludeManifestResponseCertificateChain: true`. The app's key must be certified before
the first build. No native code change.

### CLI

- `ota recovery init [--replace]` — owner; passphrases from a prompt (or `OTA_RECOVERY_PASSPHRASE_1`
  / `_2` for tests); writes both files in the current folder (refuses inside a git working tree
  unless `--force`), asks for each passphrase again, asks "Stored both files away from this
  laptop? (yes)", then registers.
- `ota recovery certify --app <slug> --file <holder file>`; `rotate`; `renew` (Expo);
  `check --file` — passphrase from prompt or `OTA_RECOVERY_PASSPHRASE`.
- `ota recovery status` — holders, last check, apps' certificate state.
- `ota init` on a managed app in an org with a recovery set prints the recovery values to build
  with and warns when the key isn't certified yet.

### Dashboard

- Organization settings → **Recovery keys**: holder 1 and 2, last proven, "Check due" after
  6 months (owner/admin see a reminder line on the organization page too), or "No recovery keys —
  run `ota recovery init`".
- App settings → Signing keys: a "Recovery" column — "Serial 2, protected", "Not certified",
  "Expires in 41 days" (Expo, amber from 60 days, red when expired).

## Errors (new codes)

- `409 recovery_exists` (init without `--replace`), `404 no_recovery_set`.
- `422 bad_key_certificate` (signature, chain, fields), `409 serial_conflict` (not highest+1 or
  equal), `422 certificate_too_long` (Expo > 366 days).
- `422 recovery_check_failed` (challenge signature doesn't verify; challenge expired after 5 min).

## Left to the builder

Table and route shapes beyond the above; prompt wording; dashboard layout within existing
patterns; how the challenge nonce is stored (single-use, 5 minutes); batching of re-signs.
The Expo chain check in the server must follow `CertificateChain.kt` (chain order, CA flags,
keyCertSign, pathLen, validity) and is unit-tested with chains the CLI makes.
