# Managed signing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every app's signing key lives in an OpenBao key safe; the server signs releases with it, and no private key is ever on a laptop.

**Architecture:** A `KeySafe` server module talks HTTP to OpenBao's transit engine (non-exportable keys). `app_keys` gains `custody` and `certificate_pem`. App creation makes managed key `main`; release commit signs with the key safe when the key is managed. The CLI drops the local signer for managed apps; the dashboard shows custody and can create managed keys.

**Tech Stack:** NestJS + Fastify, Drizzle/Postgres (FORCE RLS), OpenBao 2.x transit, node-forge (certificate), commander CLI, Next.js dashboard, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-28-managed-signing-design.md`

## Global Constraints

- Transit key name: `app-<app uuid>-<keyId>`; created `exportable: false`, `allow_plaintext_backup: false`.
- Key types: React Native `ed25519`; Expo `rsa-2048`, signing with `signature_algorithm: pkcs1v15`, `hash_algorithm: sha2-256`. Server-side algorithms stay `ed25519` / `rsa-v1_5-sha256`.
- `custody` values: `managed` | `customer`; existing rows become `customer`.
- Config: `OTA_KEY_SAFE_URL`, `OTA_KEY_SAFE_TOKEN` (server); `infra/.env` gains the dev root token.
- Errors: `503 key_safe_unavailable` (key safe unreachable or erroring); `422 signature_not_expected` (signatures sent for a managed key); unchanged codes for customer keys.
- No private key bytes in the database, logs, responses, audit rows or repo. Never call transit export/backup.
- Phones verify exactly as today; existing own-key apps and `OTA_SIGNING_KEY` keep working.
- CLI copy: `ota init` on a managed app prints `Signing: managed by OTA (key <keyId>). No private key is stored on this machine.`
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Key safe down during app creation or commit → 503, no app row / no committed release, never an unsigned release.
2. A managed-key commit that sends signatures, or a customer-key commit without them → 422; nothing stored.
3. Org B can't make the key safe sign with org A's key (keyId resolves only within the URL's app under RLS).
4. A retired managed key is refused at commit like a retired customer key (`key_not_active`).
5. An Expo managed certificate verifies with expo-updates' own checker (`@expo/code-signing-certificates`) and its public key matches the key safe's.

---

### Task 1: Key safe container and `KeySafe` module

**Files:**
- Modify: `infra/docker-compose.yml`, `infra/.env.example`, `infra/test-compose.sh` (if it lists services), `scripts/setup-env.sh` (dev token), `server/src/config.ts`, `server/src/app.module.ts`
- Create: `server/src/keys/key-safe.ts`
- Test: new `server/test/key-safe.test.ts`

**Interfaces:**
- Produces: `KEY_SAFE` injection token; `interface KeySafe { createKey(name: string, type: 'ed25519' | 'rsa-2048'): Promise<void>; publicKeyPem(name: string): Promise<string>; sign(name: string, bytes: Buffer, type: 'ed25519' | 'rsa-2048'): Promise<string /* base64 */>; }`; `transitKeyName(appId: string, keyId: string): string`; `KeySafeUnavailable` → mapped to `ApiError('key_safe_unavailable', 503, …)`.

- [ ] Step 1: Failing tests against the real container: create ed25519 and rsa-2048 keys; `publicKeyPem` returns SPKI PEM; `sign` output verifies with node `crypto.verify` (null for ed25519, `sha256` PKCS#1 for RSA); creating the same name twice is fine (idempotent); a wrong token → `KeySafeUnavailable`; transit refuses export of the key (call the export endpoint directly in the test and expect an error).
- [ ] Step 2: Run `cd server && npx vitest run test/key-safe.test.ts` — Expected: FAIL.
- [ ] Step 3: Add the `openbao` service (dev mode, `BAO_DEV_ROOT_TOKEN_ID` from `.env`, port 8200, health check), enable transit at startup (an init container or the server's first call — builder's choice, must be idempotent), implement `HttpKeySafe` with `fetch` (timeout 5 s), register in the module.
- [ ] Step 4: Run again — Expected: PASS. `npx tsc --noEmit`, eslint clean.
- [ ] Step 5: Commit `feat(server): OpenBao key safe`.

### Task 2: `custody` and certificates in `app_keys`; managed key creation

**Files:**
- Modify: `server/src/db/schema/tenancy.ts`, `server/src/keys/keys.service.ts`, `server/src/keys/keys.controller.ts`, `server/src/projects/catalog.service.ts` (app create)
- Create: `server/drizzle/0016_managed_signing.sql` (generated), `server/src/keys/certificate.ts`
- Test: `server/test/keys.test.ts` (extend), new `server/test/managed-keys.test.ts`

**Interfaces:**
- Consumes: `KeySafe` (Task 1).
- Produces: `KeysService.createManaged(tx | ctx, app, keyId)`; key view gains `custody` and `certificate` (PEM or null); `makeCodeSigningCertificate(publicKeyPem, signTbs: (tbs: Buffer) => Promise<string>, commonName): Promise<string>`.

- [ ] Step 1: Failing tests: creating an Expo app returns/lists key `main` with `custody: 'managed'`, `algorithm: 'rsa-v1_5-sha256'` and a certificate that `@expo/code-signing-certificates` accepts (validity + code-signing EKU) whose public key equals the key safe's; an RN app gets `ed25519` and no certificate; `POST …/keys {keyId:'k2', custody:'managed'}` as admin → 201, as developer → 403; with a public key it registers `customer` as before; key safe down (point config at a closed port in a dedicated test app) → app create 503 and no app row.
- [ ] Step 2: Run the two test files — Expected: FAIL.
- [ ] Step 3: Implement. Migration backfills `custody='customer'`. Create the transit key before the DB insert; a failed insert leaves an unused transit key (harmless).
- [ ] Step 4: Run again plus `test/openapi.test.ts test/matrix.test.ts test/isolation.test.ts` — Expected: PASS.
- [ ] Step 5: Commit `feat(server): managed signing keys`.

### Task 3: Commit signs with the key safe

**Files:**
- Modify: `server/src/releases/releases.service.ts`, `server/src/releases/releases.controller.ts` (body schema)
- Test: `server/test/managed-release.test.ts` (new)

**Interfaces:**
- Consumes: Task 2 key view, `KeySafe.sign`.
- Produces: commit body `{ keyId, description, rollback, descriptionSignature?, rollbackSignature? }`.

- [ ] Step 1: Failing tests: commit with a managed key and no signatures → 200, stored signatures verify with the key's public key, the Expo/RN device routes serve them; signatures sent for a managed key → 422 `signature_not_expected`; customer key without signatures → 422 (field errors); retired managed key → 422 `key_not_active`; key safe down → 503 and release still a draft; org B's session on A's commit → 404; audit `release.commit` has `custody`.
- [ ] Step 2: Run — Expected: FAIL.
- [ ] Step 3: Implement: description/rollback checks run first, then signing; signing happens before the transaction that commits.
- [ ] Step 4: Run again plus the existing release and device-route tests — Expected: PASS.
- [ ] Step 5: Commit `feat(server): sign managed releases in the key safe`.

### Task 4: CLI uses managed keys

**Files:**
- Modify: `cli/src/core/config.ts`, `cli/src/core/signing.ts`, `cli/src/core/publish.ts`, `cli/src/commands/init.ts`, `cli/src/commands/keys.ts`, `cli/src/commands/release.ts`, `cli/src/doctor/project.ts`
- Test: `cli/test/init.test.ts`, `cli/test/release.test.ts`, `cli/test/keys.test.ts`, `cli/test/doctor-project.test.ts`

**Interfaces:**
- Consumes: Task 2 key view (`custody`, `certificate`, `publicKey`), Task 3 commit body.
- Produces: `signing: { keyId; custody?: 'managed' | 'customer'; privateKey?; certificate?; publicKey? }`; `loadSigner` returns `null` for managed.

- [ ] Step 1: Failing tests: `ota init` on a new Expo app writes `ota.json` with `custody: 'managed'`, writes `keys/ota-main-certificate.pem` equal to the server's, writes no private key, prints the Global Constraints line; RN writes the public key file and prints the `OTAPublicKey` value; `ota release` on it commits with no key file and no `OTA_SIGNING_KEY`; an old-style `ota.json` with `privateKey` still releases with the file; `ota keys rotate --key-id k2` creates a managed key (admin token) and updates `ota.json`; `--own-key` keeps local generation; `ota doctor` doesn't ask for a private key on a managed app.
- [ ] Step 2: Run `cd cli && npx vitest run` — Expected: FAIL on the new tests.
- [ ] Step 3: Implement. Update the fixtures' `ota.json` only where a test needs own keys.
- [ ] Step 4: Run `cd cli && npx vitest run`, tsc, eslint — Expected: PASS/clean.
- [ ] Step 5: Commit `feat(cli): managed signing: no private key on the laptop`.

### Task 5: Dashboard signing keys

**Files:**
- Modify: `dashboard/app/o/[org]/p/[project]/a/[app]/settings/page.tsx`
- Test: `dashboard/test/settings.test.tsx`

- [ ] Step 1: Failing tests: keys table shows "Managed by OTA" / "Your own key"; "Create managed key…" (owner/admin only) asks for the key ID and posts `{keyId, custody:'managed'}`; a managed Expo key offers "Download certificate", an RN one "Copy public key"; the hint under the heading no longer says the private key is made with `ota keys init` for managed apps.
- [ ] Step 2: Run `cd dashboard && npx vitest run test/settings.test.tsx` — Expected: FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: All dashboard tests, tsc, eslint — Expected: PASS/clean.
- [ ] Step 5: Commit `feat(dashboard): managed signing keys`.

## Closing

- Root `pnpm lint && pnpm typecheck` — Expected: exit 0.
- Root `pnpm test` with `caffeinate -i`, nothing else using the test database — Expected: all pass.
- CI: the "local infra" job brings up OpenBao (check `.github/workflows` runs the compose file that now includes it).
- `server/README.md`: config table rows for `OTA_KEY_SAFE_URL` / `OTA_KEY_SAFE_TOKEN`; a "Manual smoke: managed signing" section (new Expo app → `ota init` → `ota release` with no key file → device route serves a signature that verifies).
- `docs/ROADMAP.md`: note build 7b must run OpenBao in non-dev mode (storage, unseal, backups).
