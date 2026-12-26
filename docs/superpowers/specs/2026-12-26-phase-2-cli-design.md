# Phase 2.4: CLI design

Date: 2026-12-26. Status: approved approach, written for planning.
Builds on: Phase 2.1 backend core (device login, CI tokens, keys), Phase 2.2 release pipeline, Phase 2.3 Expo adapter (PR #8), POC 4 (`poc/ota-cli`, `poc/adapter-*`), the Phase 2.3 device run's throwaway `poc/expo-e2e/publish.ts`.

## 1. Intent

A beta customer goes from nothing to a signed update on their users' phones with a handful of `ota` commands, on their machine or in CI. The server side is done; this build is the tool. Signing keys stay with the customer: the CLI signs on the machine it runs on.

## 2. Goals

- Commands: `login`, `logout`, `init`, `keys init|list|rotate`, `release`, `deploy`, `rollout`, `pause`, `resume`, `rollback`, `doctor`, `ci github`.
- Expo and bare React Native apps, through internal framework adapters behind one contract (POC 4's design). The core never names a framework.
- Works the same in CI from two environment variables (`OTA_TOKEN`, `OTA_SIGNING_KEY`).
- Proven: tests against the real server, and the Phase 2.3 emulator checks re-run with `ota` commands in place of `publish.ts`.

## 3. Non-goals

- Publishing `@ota/cli` to npm (beta operations, build 7). Users run it from the repo (`pnpm --filter @ota/cli build`, then `node cli/dist/index.js` or `pnpm link`).
- Third-party adapter plugins loaded at runtime (POC 4 proved the shape; the MVP ships two built-in adapters).
- Cloud key storage (KMS), dashboard features, release listing/search.
- Windows-specific handling beyond what Node gives for free.

## 4. Anti-goals

- A private key ever sent to the server, printed, or written into a tracked file.
- A command that changes production without saying exactly what it changed.
- Credentials stored world-readable.

## 5. Constraints

- `cli/` package (`@ota/cli`, ESM, Node ≥ 22.13, `commander` already a dependency). Existing `ota doctor` (dev-tool checks) stays and grows project checks.
- Server APIs as merged: `POST /v1/device/code` `{clientName?}`, `POST /v1/device/token` `{device_code}` → `{access_token, token_type: "bearer", expires_in}` (RFC 8628 errors `authorization_pending`, `slow_down`, `expired_token`, `access_denied`); release draft/commit/deploy/rollback routes; `POST .../ci-tokens` `{name, expiresInDays (1–365), scopes: [{env, actions: ["read"|"publish"]}]}`; keys `{algorithm: "ed25519"|"rsa-v1_5-sha256", keyId, publicKey}`.
- Description formats exactly as the server checks them (`server/src/releases/protocols/expo-updates-v1.ts`, `native-v1.ts`); asset URL `<assetBaseUrl>/<sha256>`; rollback commitTime = createdAt + 1 ms.
- Expo code signing needs an X.509 certificate in the app (`updates.codeSigningCertificate`, `codeSigningMetadata: {keyid, alg: "rsa-v1_5-sha256"}`); expo-updates checks manifests against the certificate's key.

## 6. Design

### 6.1 Files and credentials

- **`ota.json`** (project root, committed): `{ "server": "https://…", "org": "<slug>", "project": "<slug>", "app": "<slug>", "framework": "expo"|"react-native", "platforms": ["android","ios"], "signing": { "keyId": "main", "privateKey": "keys/ota-private.pem", "certificate": "keys/ota-certificate.pem" } }` (`certificate` for Expo only).
- **Credentials:** `~/.config/ota/credentials.json` (`$XDG_CONFIG_HOME` honoured), `{ "<server url>": { "token": "…", "expiresAt": "…" } }`, file mode 0600, directory 0700.
- **Overrides:** `OTA_TOKEN` (any token: personal or CI) replaces the stored one; `OTA_SIGNING_KEY` (PEM text) replaces the private key file; `OTA_SERVER` replaces `ota.json`'s server.
- All requests send `Authorization: Bearer <token>`. A 401 says "Run `ota login`" (or "Check OTA_TOKEN" when it came from the environment).

### 6.2 Commands

- **`ota login [--server <url>]`:** device flow. Prints the `verification_uri_complete` and the user code, opens the browser (best effort; `--no-browser`), polls at `interval` honouring `slow_down`, saves the token. `ota logout` deletes it locally.
- **`ota init`:** in an app folder. Detects the framework (`expo` in package.json dependencies → expo, else `react-native` → react-native, else error). Asks (or takes flags `--org --project --app --create`) which app; can create the app (`--create`, platforms from flags, default both). Writes `ota.json` (refuses to overwrite without `--force`). For Expo prints the exact `updates` block to paste (`url: <server>/v1/expo/<app public id>/manifest`, `codeSigningCertificate`, `codeSigningMetadata`) and "after changing it, run `npx expo prebuild`". For React Native prints the native config the engine (build 5) will need (server URL, app id, public key path), marked as for build 5.
- **`ota keys init`:** generates the key: Ed25519 (react-native) or RSA-2048 plus a self-signed certificate valid 10 years (expo, via `@expo/code-signing-certificates`). Writes `keys/ota-private.pem` (0600), `keys/ota-public.pem`, `keys/ota-certificate.pem` (expo); adds `keys/ota-private.pem` to `.gitignore` (creating it if needed); registers the public key as `signing.keyId`. Refuses if the private key file exists. `ota keys list` shows the server's keys (keyId, algorithm, status). `ota keys rotate --key-id <new>` generates and registers a new key, updates `ota.json`, and prints that apps must ship a new store build with the new public key/certificate before releases signed with it reach them (the old key stays active until retired from the dashboard).
- **`ota release [--platform android|ios] [--deploy <env>[/<channel>]] [--rollout <1-100>]`:** per platform (default: all of `ota.json`'s): the adapter builds and returns an artifact set; open a draft; upload the files the server asks for; build the description and rollback for the app's protocol; sign; commit. With `--deploy`, deploy each release (rollout default 100). stdout: one line per release `<platform> <release id>`; progress on stderr.
- **Deployment commands** — target flags `--env` (default production), `--channel` (default default), `--platform` (default all), `--runtime` (default: the adapter's runtime for the current project):
  - `ota deploy <release-id> [--rollout N]`, `ota rollout <N>`, `ota pause`, `ota resume`, `ota rollback`.
  - Each prints the deployment after the change: `production/default android 1.0.0: <release id> at 50% (was 10%)`, `paused`, `rolled back to embedded`.
  - Production changes need an admin/owner token (server-enforced); the CLI shows the server's 403 message.
- **`ota doctor`:** existing tool checks, plus when `ota.json` exists: logged in (token valid: `GET /v1/me`), the app exists, the signing key file exists and its public key matches an active server key with `signing.keyId`; Expo: `app.json`/`app.config` `updates.url` equals the expected URL, the certificate file's key matches the private key, `codeSigningMetadata.keyid` equals `signing.keyId`, and `android/app/src/main/AndroidManifest.xml` (if present) has the same URL ("run `npx expo prebuild`" otherwise). Each check prints ✓/✗ with a fix line; exit 1 on any ✗.
- **`ota ci github [--env production] [--expires-in-days 90]`:** creates a CI token (`publish` + `read` on the chosen environment(s)), writes `.github/workflows/ota-release.yml` (on push to the main branch: checkout, setup Node and pnpm/npm per lockfile, install, `ota release --deploy <env>`), refuses to overwrite without `--force`, and prints the two secrets to add: `OTA_TOKEN` (shown once) and `OTA_SIGNING_KEY` (the command to copy the private key file, never its contents), plus `gh secret set` commands to run.

### 6.3 Adapters

`cli/src/adapters/{types,expo,react-native,index}.ts`. Contract (from POC 4, trimmed):

```ts
interface FrameworkAdapter {
  id: 'expo' | 'react-native';
  protocol: 'expo-updates-v1' | 'native-v1';
  keyAlgorithm: 'rsa-v1_5-sha256' | 'ed25519';
  detect(projectDir: string): Promise<boolean>;
  runtimeVersion(ctx: AdapterContext, platform: Platform): Promise<string>;
  build(ctx: AdapterContext, platform: Platform): Promise<ArtifactSet>;
  describe(draft: DraftFacts, set: ArtifactSet): { description: Buffer; rollback: Buffer };
}
```

- Expo: `expo export --platform <p>`, `expo config --json --type public` (runtime from `runtimeVersion`; a policy object is an error telling the user to set a string, since the server compares it verbatim); description = the Expo manifest with `extra.expoClient` = the public config.
- React Native: POC 4's `react-native bundle` + the app's own `hermesc` and `mapBundle`; runtime from `ota.json` `runtimeVersion` or the native app version (`android/app/build.gradle` versionName / iOS `MARKETING_VERSION`), error if neither.
- `describe` must produce bytes the server's checker accepts; the core signs them.

### 6.4 Errors and output

Human messages on stderr, data on stdout, exit 1 on failure, `--verbose` adds request ids. Server errors show `error.message` and `fields`.

### 6.5 Tests

- Unit: config/credentials (0600 mode, overrides), adapters' `describe` accepted by the server's checkers (import `expoUpdatesV1`/`nativeV1` from `server/src` in tests), Expo runtime parsing, key generation and certificate/key match, workflow file content.
- Integration against the real server (start it with `server/test/helpers/app.ts` `startTestApp`; the CLI runs in-process via an exported `run(argv, env)`): login via device flow approved with a test session, init with `--create`, keys init, release (fixture export folder so tests don't run Metro), deploy/rollout/pause/resume/rollback, doctor ✓/✗ cases, ci github creates a token with the right scopes.
- `turbo.json`: `@ota/cli#test` depends on the server's test setup (same Postgres/S3/Mailpit) — CI already starts them.
- Device: re-run `poc/expo-e2e/run.sh` with `ota` commands (`ota login` replaced by a token from the test signup) — 5 checks as Phase 2.3. `publish.ts` is deleted.

### 6.6 Builder-check answers (my calls)

1. **How CI gets `ota` before npm:** the generated workflow checks out the public `ota-update` repo at a pinned ref (`OTA_CLI_REF`, default the commit `ota ci github` was built from, set as a workflow env), builds `cli/` with pnpm, and runs `node <checkout>/cli/dist/index.js`. One step changes to `npx @ota/cli@<version>` when the CLI is published (build 7). The template has both forms behind a comment; tests assert the checkout form.
2. **Doctor's token check** uses `GET <app>` (works for personal and CI tokens), not `/v1/me`. With a CI token it reports "CI token" and skips user-only lines.
3. **Deployment targets:** `ota deploy <release-id>` takes platform and runtime from the release (`GET releases/:id`); `--env/--channel` still apply. `rollout/pause/resume/rollback` use `--runtime` or the adapter's runtime, and `--platform` or all of `ota.json`'s platforms. "was N%" comes from `GET .../deployments` first. Nothing deployed for a target → that target fails with "Nothing is deployed to <target>". Each platform is attempted; each result is printed; exit 1 if any failed.
4. **`ota release` across platforms:** build and commit every platform first. Deploy only if all committed; otherwise print the committed release ids, deploy nothing, exit 1 (the user can `ota deploy <id>`).
5. **React Native proof:** `describe` accepted by the server's `nativeV1` checker plus fixture-based release tests, and one real `ota release --platform android` on `examples/rn-app` in the device task (commit only; the engine is build 5). `poc/adapter-react-native` and `poc/adapter-expo` code is lifted with tests, not imported.
6. **Key files:** `keys/ota-<keyId>-private.pem`, `keys/ota-<keyId>-public.pem`, `keys/ota-<keyId>-certificate.pem` (expo); `ota.json` paths are relative to the project root; `keys init` refuses if the private file for `signing.keyId` exists; `rotate --key-id <new>` writes new files. The certificate and public key are committed; the private key is git-ignored. `OTA_SIGNING_KEY` works for Expo with the committed certificate.
7. **`--message <text>`** on `ota release` (server field exists, ≤ 1000 chars).

## 7. Approaches considered

- **A. Rebuild POC 4's core + adapters inside `cli/`, built-in adapters (chosen).** Proven shape, one package, no plugin loading to secure.
- **B. Keep adapters as separate packages loaded by name.** Plugin loading and versioning for no beta user's benefit.
- **C. Thin CLI that calls a server-side "build" endpoint.** Breaks customer-held keys and makes the server run customer code.

## 8. Calls left to the builder

Prompt library or plain readline for `init`'s questions; browser-open helper; exact module layout under `cli/src/`; progress output wording; how the in-process `run()` captures output.
