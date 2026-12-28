# Managed signing (build C) — design

Date: 2026-12-28. Decided with the user in conversation the same day (memory: signing-and-2fa-decisions).

## Why

Today the private signing key lives in one developer's project folder (`keys/ota-<id>-private.pem`).
If that laptop is formatted, or the developer leaves, nobody can sign updates for the 100K+ phones
that trust the key until a store release ships a new one. The user wants releasing to be as easy as
Expo ("log in, `ota init`, `ota release`") while staying signed, and to survive people leaving and
projects moving between companies.

## Goals

- Every app's signing key is held by the platform in a key safe that can sign but never hands the
  key out (non-exportable). The organization owns it, not a person.
- `ota init` writes only `ota.json` and the public key / certificate. No private key on any laptop.
- `ota release` from any member or CI token that may create releases gets the update signed by the
  key safe. Phones still verify signatures exactly as today.
- New apps get a managed key automatically when they are created: nothing to set up.
- Bring-your-own-key (today's model) stays available as an option, and existing apps keep working.

## Non-goals (this build)

- The offline recovery key and certificate chain: build D.
- Production OpenBao (non-dev mode, storage, unseal, backups) on the VM: build 7b.
- Per-organization key-safe policies or a hardware security module / cloud KMS: later.
- Moving an existing own-key app to managed without a store release: impossible (phones trust the
  old public key); rotation to a managed key + store build is the path.

## Anti-goals

- The server must never hold or log private key material, and must never fetch it from the key safe.
- A key-safe outage must never make the server accept an unsigned release.

## Approaches considered

1. **OpenBao transit engine (chosen).** Open-source Vault fork; `transit` keys are created
   non-exportable, support Ed25519 and RSA-2048 PKCS#1 v1.5 SHA-256 (what our React Native engine
   and expo-updates verify). Runs as one more container next to Postgres; the server calls it over
   HTTP. Later swappable for a cloud KMS or HSM behind the same interface.
2. **Encrypt private keys in Postgres with a server master key.** Simplest, but the server process
   then sees every private key in memory, and a database + config leak is a key leak. Rejected.
3. **Cloud KMS now (AWS KMS / GCP KMS).** Strongest, but the user has no cloud account and runs on
   a VM. Rejected for now; the `KeySafe` interface keeps the door open.

## How it works

### Key safe

- New service `openbao` in `infra/docker-compose.yml` (dev mode, root token from `infra/.env`,
  transit mounted at start). Server config: `OTA_KEY_SAFE_URL`, `OTA_KEY_SAFE_TOKEN`.
- Server module `KeySafe` with `createKey(name, type)`, `publicKey(name)`, `sign(name, bytes)`.
  Transit key name: `app-<app uuid>-<keyId>`; created with `exportable: false`,
  `allow_plaintext_backup: false`, `deletion_allowed` false. Types: `ed25519` (React Native),
  `rsa-2048` with `signature_algorithm: pkcs1v15`, `hash_algorithm: sha2-256` (Expo).
- If the key safe can't be reached: `503 key_safe_unavailable`, nothing is created or committed.

### Keys table

- `app_keys` gains `custody` (`managed` | `customer`, default `customer` for existing rows) and
  `certificate_pem` (Expo managed keys only; the self-signed code-signing certificate, public).
- For an Expo managed key the server makes the self-signed certificate (10-year validity, same
  fields as `ota keys init` makes today) and has the key safe sign its to-be-signed bytes.

### Creating managed keys

- **New app:** creating an app (`POST …/apps`) creates managed key `main` in the same request. The
  response and `GET …/keys` show it. If the key safe is down, app creation fails with 503.
- **Existing app / rotation:** `POST …/keys` with `{ keyId, custody: 'managed' }` (no public key)
  creates a managed key. Admin and owner only (`key.write`, as today).
- Own keys: `POST …/keys` with a public key (today's body) registers a `customer` key, unchanged.

### Releasing

- Commit body: signatures become optional. If the key named by `keyId` is managed, the server
  checks the description and rollback against the draft exactly as today, then signs both with the
  key safe and stores the signatures. Signatures sent for a managed key → `422`.
- Customer keys: unchanged (signatures required and verified).
- Who can make the key safe sign: whoever may commit a release (`release.create`: developers, CI
  tokens with publish). Committing doesn't make anything live; deploying is gated by release rules.
- Audit: `release.commit` records `custody`.

### CLI

- `ota.json` `signing` becomes `{ keyId, custody: 'managed', certificate?, publicKey? }` for managed
  keys; `privateKey` only for own keys. Old files (with `privateKey`, no `custody`) mean `customer`.
- `ota init` reads the app's active key. Managed: writes the public key (React Native,
  `keys/ota-<id>-public.pem`) or the certificate (Expo, `keys/ota-<id>-certificate.pem`) from the
  server, and prints the app config values. No key creation step any more.
- `ota release`: managed → no signer, commit without signatures. Own key → today's signer
  (`OTA_SIGNING_KEY` or the file).
- `ota keys rotate --key-id <id>`: creates a managed key by default; `--own-key` keeps today's
  local generation. `ota keys init`: becomes "use your own key" (`--own-key` implied), with a note
  that new apps already have a managed key.
- `ota doctor`: managed apps don't need a private key file or `OTA_SIGNING_KEY`.

### Dashboard

- App settings → Signing keys: a "Custody" column ("Managed by OTA" / "Your own key"), a
  "Create managed key…" button (admins and owner, asks for the key ID), and for managed keys
  "Download certificate" (Expo) or "Copy public key" (React Native).

## Constraints

- Phones verify exactly as today; no SDK or app change.
- Existing own-key apps and `OTA_SIGNING_KEY` in CI keep working unchanged.
- Server tests and CI's "local infra" job need the OpenBao container.
- No private key bytes in the database, logs, responses or the repo.

## Left to the builder

- Exact OpenBao image tag (a current `openbao/openbao` 2.x), health check, dev-mode flags.
- How the certificate's to-be-signed bytes are produced (node-forge, as
  `@expo/code-signing-certificates` uses) — must verify with `expo-updates`' checker in a test.
- Error copy, beyond the codes named here.
