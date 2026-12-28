# Recovery keys Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An offline, per-organization recovery set (two holders) that vouches for each app's managed signing key, so phones can move to a new key after theft or loss without a store release.

**Architecture:** Holders' private keys stay in passphrase-encrypted files made by the CLI; the server stores public halves, validates key certificates (our Ed25519 format for React Native, X.509 chains for Expo), serves them on device routes, and re-signs releases on rotation. The React Native engine (Android, iOS) verifies certificates and enforces serials; Expo apps rely on expo-updates' existing chain check.

**Tech Stack:** NestJS + Drizzle/Postgres (RLS), node-forge (server and CLI), commander CLI, Kotlin (Android SDK), Swift/CryptoKit (iOS SDK), Next.js dashboard, Vitest, JUnit, XCTest.

**Spec:** `docs/superpowers/specs/2026-12-28-recovery-keys-design.md`

## Global Constraints

- React Native key certificate payload, exactly: `{"type":"otaKeyCertificate","appId":"<app public id>","keyId":"<keyId>","serial":<n>,"publicKey":"<raw ed25519 base64>"}`, Ed25519-signed by a holder key; the signed bytes are stored and served as is.
- Expo root: self-signed, `cA=true pathLen=1`, `keyUsage keyCertSign,cRLSign` critical, 30 years. Intermediate (holder 2): issued by root, `cA=true pathLen=0`, same usage, 30 years. Leaf: `digitalSignature` + `codeSigning` (critical), `cA=false`, ≤ 366 days (server refuses longer; CLI issues 365).
- Holder files: `ota-recovery-<org>-holder<1|2>.json`, mode 0600, `{version:1, org, holder, ed25519PrivateKey, rsaPrivateKey, rsaCertificate, rootCertificate}`, private keys as encrypted PKCS#8 PEM (`aes-256-cbc`, passphrase). Never uploaded, never logged.
- Serial: first certificate of an app = 1; a new key = highest + 1; renewal of the same key = same serial.
- Engine: `dev.ota.recoveryKeys` / `OTARecoveryKeys` = 1–2 raw Ed25519 keys, base64, comma-separated; embedded `publicKey` counts as serial 1 and is accepted only while highest accepted serial ≤ 1; highest serial is stored per app id and survives runtime changes.
- Permissions: register/replace set — owner, fresh session; certify/rotate/renew/check — owner or admin, fresh session or personal token; CI tokens never.
- Errors: `409 recovery_exists`, `404 no_recovery_set`, `422 bad_key_certificate`, `409 serial_conflict`, `422 certificate_too_long`, `422 recovery_check_failed`.
- Apps built before this keep verifying exactly as today; own-key apps unchanged.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A forged or replayed key certificate (wrong app, lower serial, signed by a retired set or by the key safe's own key) is refused by server and engine.
2. Rotation with the key safe failing part-way: retrying resumes; no release is left signed by a key whose certificate phones would refuse.
3. Expo chain checks match `CertificateChain.kt` (order, CA flags, keyCertSign bit, pathLen, validity), including a leaf issued by holder 2.
4. Engine state: highest serial survives a runtime change and app restart; an app without recovery keys ignores `keyCertificate`.
5. The holder file is never written unencrypted, never inside a git tree without `--force`, and passphrases never reach output.

---

### Task 1: Recovery set on the server

**Files:**
- Create: `server/drizzle/0017_recovery_keys.sql` (generated), `server/src/recovery/recovery.module.ts`, `recovery.controller.ts`, `recovery.service.ts`, `server/src/recovery/x509-chain.ts`
- Modify: `server/src/db/schema/tenancy.ts`, `server/src/authz/permissions.ts`, `server/src/app.module.ts`, `server/test/db-guard.test.ts` (tenant table list), openapi/matrix tests
- Test: `server/test/recovery-set.test.ts`, `server/test/x509-chain.test.ts`

**Interfaces:**
- Produces: table `recovery_keys`; `GET/POST /v1/orgs/:org/recovery` (`{holders:[{holder, ed25519PublicKey, certificate}], replace?}`); `POST /v1/orgs/:org/recovery/challenge` → `{nonce, expiresAt}`; `POST /v1/orgs/:org/recovery/check` `{holder, nonce, signature}`; `validateChain(chainPems: string[], rootPem: string, now: Date): forge.pki.Certificate` (leaf) throwing on any `CertificateChain.kt` rule; permissions `recovery.admin` (owner), `recovery.use` (owner, admin).

- [ ] Step 1: Failing tests: owner registers a set (2 holders; holder 2's certificate must chain to holder 1's root, holder 1's must be a self-signed CA root) → 201 and GET shows both without private material; admin → 403; second POST → 409 `recovery_exists`, with `replace: true` → old retired; challenge + check with holder's Ed25519 signature → `lastCheckedAt` set; wrong signature or reused/expired nonce → 422 `recovery_check_failed`; org B can't see org A's set. `x509-chain.test.ts`: forge-made root/intermediate/leaf pass; leaf without codeSigning, CA without keyCertSign, intermediate under pathLen 0, expired cert, wrong order → throw.
- [ ] Step 2: Run `cd server && npx vitest run test/recovery-set.test.ts test/x509-chain.test.ts` — Expected: FAIL.
- [ ] Step 3: Implement (nonces in a small table or the existing rate-limit store; single use, 5 minutes).
- [ ] Step 4: Run them plus `test/db-guard.test.ts test/openapi.test.ts test/matrix.test.ts`, tsc, eslint — Expected: PASS.
- [ ] Step 5: Commit `feat(server): organization recovery set`.

### Task 2: Key certificates, device routes and rotation

**Files:**
- Create: `server/drizzle/0018_key_certificates.sql`, `server/src/recovery/key-certificates.service.ts`
- Modify: `server/src/db/schema/tenancy.ts` (app_keys columns), `server/src/keys/keys.controller.ts` (`POST :id/certificate`), `server/src/keys/keys.service.ts` (list shows serial, certificate state), `server/src/deployments/lookup.ts`, `server/src/native/native.controller.ts`, `server/src/expo/expo.controller.ts`
- Test: `server/test/key-certificates.test.ts`, `server/test/recovery-rotate.test.ts`

**Interfaces:**
- Consumes: Task 1 table and `validateChain`.
- Produces: `POST …/apps/:app/keys/:id/certificate` body `{payload, signature}` (React Native) or `{chain: string[]}` (Expo) → key view with `serial`, `certificateNotAfter`; device lookup returns `keyCertificate?: {payload, signature}` / `certificateChain?: string`; native reply field `keyCertificate`; Expo multipart part `certificate_chain`; key view fields `serial`, `certified`, `certificateNotAfter`.

- [ ] Step 1: Failing tests: certify serial 1 (RN and Expo, holder 1 and holder 2) → recorded, `lastCheckedAt` of the signer set; wrong appId/keyId/publicKey, signature by a retired set, chain to another org's root → 422 `bad_key_certificate`; serial 3 when highest is 1 → 409 `serial_conflict`; Expo 400-day leaf → 422 `certificate_too_long`; Expo renewal (same key, same serial) accepted; native device reply carries `keyCertificate`, Expo reply a `certificate_chain` part (leaf then intermediate). Rotation: new managed key + serial 2 → every committed release re-signed (signatures verify with the new key, `key_id` updated), old key retired, device reply serves serial 2; key safe down mid-way → 503, retry with the same certificate finishes; a customer key can't be certified (422).
- [ ] Step 2: Run them — Expected: FAIL.
- [ ] Step 3: Implement. Re-sign outside transactions in batches of 50, each batch recorded in one transaction; check every signature with the new public key before recording.
- [ ] Step 4: Run them plus `test/managed-release.test.ts test/native-manifest.test.ts test/expo-manifest.test.ts test/keys.test.ts`, tsc, eslint — Expected: PASS.
- [ ] Step 5: Commit `feat(server): key certificates, served to phones, and rotation`.

### Task 3: CLI recovery commands

**Files:**
- Create: `cli/src/commands/recovery.ts`, `cli/src/core/recovery-file.ts`, `cli/src/core/certificates.ts`
- Modify: `cli/src/commands/index.ts`, `cli/src/commands/init.ts`, `cli/src/core/managed.ts` (`pickManagedKey`: highest serial, then newest), `cli/src/commands/release.ts`
- Test: `cli/test/recovery.test.ts` (managed test server)

**Interfaces:**
- Consumes: Task 1–2 routes.
- Produces: `ota recovery init [--replace] [--force]`, `certify --app --file`, `rotate --app --file`, `renew --app --file`, `check --file`, `status`; `makeRecoverySet(org): {holders: HolderFile[]}`, `rnKeyCertificate(...)`, `expoLeaf(...)` in `certificates.ts`.

- [ ] Step 1: Failing tests: `init` (passphrases from `OTA_RECOVERY_PASSPHRASE_1/_2`, confirmation from `OTA_RECOVERY_CONFIRM=yes`) writes two 0600 files whose private keys are encrypted (no `BEGIN PRIVATE KEY`, only `BEGIN ENCRYPTED PRIVATE KEY`), refuses inside a git tree without `--force`, registers the set; `certify` with holder 2 on an Expo and an RN app → server shows serial 1; `ota init` then prints `dev.ota.recoveryKeys` / `OTARecoveryKeys` (RN) or writes `keys/ota-recovery-root.pem` and prints `codeSigningIncludeManifestResponseCertificateChain` (Expo); `rotate` → serial 2, prints the re-signed count; `ota release` after rotation commits with the new key without editing `ota.json`; `renew` keeps the serial; `check` records the date; a wrong passphrase → a clear error and nothing sent; output never contains the passphrase.
- [ ] Step 2: Run `cd cli && npx vitest run test/recovery.test.ts` — Expected: FAIL.
- [ ] Step 3: Implement (node crypto for Ed25519 and encryption; node-forge for certificates).
- [ ] Step 4: Run `cd cli && npx vitest run`, tsc, eslint — Expected: PASS.
- [ ] Step 5: Commit `feat(cli): recovery keys`.

### Task 4: Android engine verifies key certificates

**Files:**
- Modify: `sdk/android/ota-sdk/src/main/kotlin/dev/ota/sdk/OtaConfig.kt`, `ManifestVerifier.kt`, `UpdateChecker.kt`, `EngineState.kt`, `StateStore.kt`
- Test: `sdk/android/ota-sdk/src/test/kotlin/dev/ota/sdk/KeyCertificateTest.kt`, `UpdateCheckerTest.kt`, `StateStoreTest.kt`

**Interfaces:**
- Produces: `OtaConfig.recoveryKeys: List<ByteArray>`, `publicKey: ByteArray?`; `EngineState.keySerial: Long = 0`, `keySerialAppId: String?`; `KeyCertificates.verify(payload, signature, recoveryKeys, appId, minSerial): KeyCertificate(keyId, serial, publicKey)`.

- [ ] Step 1: Failing tests (vectors made with the CLI's format): a certificate by either recovery key is accepted and its key verifies the manifest; wrong app id, serial below stored, signature by an unknown key → rejected; no certificate with embedded key while stored serial ≤ 1 → accepted, after serial 2 seen → rejected; an app without recovery keys ignores `keyCertificate`; serial stored after verification survives a runtime change and a state reload; meta-data parsing of `dev.ota.recoveryKeys` (1 or 2 keys, publicKey optional only when recovery keys set).
- [ ] Step 2: Run `cd sdk/android && ./gradlew test` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run `./gradlew test ktlintCheck` — Expected: PASS.
- [ ] Step 5: Commit `feat(android): verify key certificates from recovery keys`.

### Task 5: iOS engine verifies key certificates

**Files:**
- Modify: `sdk/ios/Sources/OTASDK/OTAConfig.swift`, `ManifestVerifier.swift`, `UpdateChecker.swift`, `EngineState.swift`, `StateStore.swift`
- Test: `sdk/ios/Tests/OTASDKTests/KeyCertificateTests.swift`, `UpdateCheckerTests.swift`, `StateStoreTests.swift`

**Interfaces:**
- Produces: the same rules and names as Task 4 in Swift (`OTAConfig.recoveryKeys: [Data]`, `publicKey: Data?`, `EngineState.keySerial`, `keySerialAppId`, `KeyCertificates.verify`), Info.plist key `OTARecoveryKeys`.

- [ ] Step 1: Failing tests mirroring Task 4 (same vectors).
- [ ] Step 2: Run `cd sdk/ios && swift test` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run `swift test` — Expected: PASS.
- [ ] Step 5: Commit `feat(ios): verify key certificates from recovery keys`.

### Task 6: Dashboard

**Files:**
- Create: `dashboard/components/recovery-keys.tsx`
- Modify: `dashboard/app/o/[org]/settings/page.tsx` (or the org settings page that exists), `dashboard/app/o/[org]/page.tsx` (reminder line), `dashboard/app/o/[org]/p/[project]/a/[app]/settings/page.tsx` (Recovery column)
- Test: `dashboard/test/recovery-keys.test.tsx`, `dashboard/test/settings.test.tsx`

- [ ] Step 1: Failing tests: no set → "No recovery keys" with `ota recovery init`; two holders with last-proven dates; a holder last proven 7 months ago → "Check due" (and the org page reminder for owner/admin, not for developers); keys table shows "Serial 2, protected", "Not certified", "Expires in 41 days" (amber ≤ 60 days, "Expired" red).
- [ ] Step 2: Run `cd dashboard && npx vitest run test/recovery-keys.test.tsx test/settings.test.tsx` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: All dashboard tests, tsc, eslint — Expected: PASS.
- [ ] Step 5: Commit `feat(dashboard): recovery keys`.

## Closing

- Root `pnpm lint && pnpm typecheck` — Expected: exit 0.
- Root `pnpm test` (with `caffeinate -i`, nothing else on the test database) — Expected: all pass.
- `server/README.md`: "Recovery keys" section (holder files, what to store where, the 6-month check, Expo yearly renewal) and "Manual smoke: recovery keys" (init → certify → build values → release → rotate → release with no ota.json change; device smoke steps for an RN build with `dev.ota.recoveryKeys`).
- `docs/ROADMAP.md`: note build D done and that 7b must back up `recovery_keys` with the database.
