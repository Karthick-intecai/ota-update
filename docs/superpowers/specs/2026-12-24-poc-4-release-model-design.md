# POC 4: one release model, two device protocols, pluggable CLI (design)

Date: 2026-12-24 · Roadmap: Phase 1, POC 4 (`docs/ROADMAP.md`) · Builds on POC 1 (`poc/expo-server`), POC 2 (`poc/rn-server`, `sdk/android/ota-sdk`), POC 3 (decisions: patches at publish time, Ed25519 for our engine, RSA for Expo).

## Intent

The roadmap asks: *does one release model feed both the Expo server and the RN engine?* Pass criteria: **the same release record serves both clients; a second CLI plug-in can be added without touching the CLI core.**

Why now: Phase 2 builds the production backend, release pipeline, Expo adapter and CLI on one data model and one plug-in design (research report §10, §17). If that model has to bend per framework, every later framework costs backend work. POC 4 tests the model with real apps before months of production code depend on it.

Today POC 1 and POC 2 each read their own on-disk folder in their own shape (Expo: Base64URL SHA-256, RSA + X.509, `multipart/mixed`, directives in the manifest response; ours: hex SHA-256, Ed25519 envelope, 204 for no update). Nothing is shared.

## Goals

1. **One release model** in Postgres: an app, releases made of role-tagged artifacts, an opaque runtime ID, and a per-channel deployment pointer. No Expo or RN fields in the tables; framework extras live in an opaque `metadata` JSON blob.
2. **Two protocol facades** on one backend, both reading only that model:
   - `expo-updates-v1`: what POC 1's server answered (manifest, assets, signatures, `noUpdateAvailable`, `rollBackToEmbedded`).
   - `native-v1`: what POC 2's server answered (signed envelope, 204, `rollBackToEmbedded` directive, ranged asset downloads).
3. **A CLI with adapter plug-ins:** `ota release` (and `ota rollback`) in a small core that knows no framework. Adapters `adapter-expo` and `adapter-react-native` turn their framework's build output into the shared artifact set.
4. **Proof on real apps:** the stock Expo SDK 58 app and the bare RN demo app each install an update published by the CLI, and each obeys a rollback, all from the one backend.
5. **Proof of extensibility:** a toy third adapter (`adapter-web`: a folder of web files) is added with **no change to the CLI core or the backend**, shown by a git diff over those folders.

## Non-goals

- Patches (POC 3 settled them; the MVP builds them at publish time). The Expo facade serves full assets only.
- Auth, users, organizations, RBAC, API tokens, rate limits, audit log (Phase 2 item 1). A single static admin token on the write endpoints is enough.
- The dashboard, telemetry, staged rollouts, multiple channels beyond `production`.
- iOS device runs. The protocols were proven on iOS in POC 1 and 2; this POC is about the backend model, so Android emulator runs suffice. Protocol tests run on both platforms' requests.
- Production hardening: the code is throwaway under `poc/`. The NestJS `server/` and the real `cli/` stay untouched.
- Key management. The facades reuse POC 1's RSA key and POC 2's Ed25519 key, read from local files.

## Anti-goals (would make this a failure even if it works)

- Expo or RN concepts (multipart, `expoClient`, `launchAsset` naming, hex vs Base64URL) appearing in the tables or the core release code instead of the facades and adapters.
- A facade that reaches into another facade's code, or an adapter that the CLI core imports by name.
- Rebuilding either device client's protocol. The stock `expo-updates` client and POC 2's engine are used unchanged.

## Constraints

- Node 24 + TypeScript with type stripping, Fastify, Vitest, like POC 1–3. pnpm workspace.
- Local infra from Phase 0: Postgres 17 and SeaweedFS (S3 API) in `infra/docker-compose.yml`. Files go to SeaweedFS by content hash; release rows go to Postgres.
- Device apps reach the Mac over the network (Android emulator: `10.0.2.2`). Both apps are rebuilt once with the new update URLs; the signing keys stay the same as POC 1/2.
- Machine: Intel Mac, ~33 GB free, 8 GB-class memory pressure seen in POC 3 (one emulator at a time).

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. New throwaway backend + CLI under `poc/` (Fastify, Postgres, SeaweedFS), adapters as separate workspace packages** | Fast, matches POC 1–3 tooling, uses the real storage pieces, keeps production packages clean | **Chosen** |
| B. Build it into the real NestJS `server/` and `cli/` now | Less throwaway, but drags Phase 2 decisions (modules, auth, migrations) into a POC and blurs "answers, not product" | ✘ |
| C. Keep POC 1/2 servers and add a translation layer that writes both folder formats | Cheapest, but proves nothing about a shared model: two stores remain | ✘ |

## Design

### Packages (all under `poc/`)

- `poc/release-api`: Fastify backend. Modules: `model` (Postgres access), `storage` (S3 client to SeaweedFS), `admin` (write API used by the CLI), `facade-expo`, `facade-native`.
- `poc/adapter-api`: types only (the build-side contract): `ArtifactRole`, `ArtifactFile`, `ArtifactSet`, `AdapterDescriptor`, `FrameworkAdapter`, and the adapter conformance suite (a function any adapter's tests call).
- `poc/ota-cli`: the CLI core. Reads `ota.config.json` (`{ "server": "...", "app": "...", "adapters": ["@ota/poc-adapter-expo"] }`), loads adapters with dynamic `import()` by package name, checks each adapter's `apiVersion`, and calls it. Knows no framework names.
- `poc/adapter-expo`, `poc/adapter-react-native`, later `poc/adapter-web`.

### Data model (Postgres)

```
apps(id text pk, name text)
releases(id uuid pk, app_id → apps, platform text, runtime_id text, adapter_id text,
         created_at timestamptz, metadata jsonb)
artifacts(release_id → releases, role text check in ('launch','asset'), path text,
          sha256 text /* hex */, size bigint, content_type text, primary key(release_id, path))
deployments(app_id, channel text default 'production', platform, runtime_id,
            release_id uuid null, rolled_back_to_embedded_at timestamptz null,
            updated_at, primary key(app_id, channel, platform, runtime_id))
```

- `runtime_id` is compared for equality only. Each adapter decides it (Expo: the app config's `runtimeVersion`; RN: the `dev.ota.runtimeVersion` the app is built with).
- Exactly one `launch` artifact per release; any number of `asset`s. File bytes live in SeaweedFS at `blobs/<sha256>`, deduplicated.
- `metadata` is opaque to the backend. Only the facade that needs a field reads it (Expo: `expoClient`, the app config the Expo manifest embeds).
- **Publishing** inserts the release and points the deployment at it (clears any rollback). **Rolling back** sets `rolled_back_to_embedded_at` on the deployment; publishing again clears it.

### Admin API (CLI → backend), bearer token

- `PUT /admin/blobs/:sha256`: upload bytes; the server checks the hash. Idempotent.
- `POST /admin/apps/:app/releases`: body = an `ArtifactSet` (platform, runtimeId, files with role/path/sha256/size/contentType, adapterId, metadata). Rejects if a referenced blob is missing or the set breaks the model's rules (one launch, safe relative paths). Creates the release and moves the deployment.
- `POST /admin/apps/:app/rollback`: `{ platform, runtimeId }` → rollback to embedded.

### Device facades

Both read the deployment for `(app, 'production', platform, runtimeId)` and its release rows, nothing else.

- **`/expo/v1/:app/manifest` and `/expo/v1/:app/assets`**: behaviour as POC 1's server for full updates. Hashes converted to Base64URL, manifest built from artifacts + `metadata.expoClient`, `multipart/mixed`, RSA `expo-signature` when asked, `noUpdateAvailable` when the device already runs the release, `rollBackToEmbedded` directive with the rollback time. Expo needs a UUID update ID: the release UUID is used directly.
- **`/native/v1/:app/manifest` and `/native/v1/:app/assets`**: behaviour as POC 2's server. The manifest JSON (POC 2's shape: id, createdAt, runtimeVersion, platform, launchAsset, assets with hex sha256/size/path) is built from rows, Ed25519-signed in the envelope; 204 when current; `rollBackToEmbedded` directive envelope; asset downloads support `Range: bytes=N-`.
- Assets stream from SeaweedFS through the backend (no redirects in this POC).

### CLI

```
ota release --platform android|ios [--message "..."]   # adapter.build() → upload blobs → POST release
ota rollback --platform android|ios                     # resolves runtimeId via the adapter, POST rollback
```

- `adapter-expo.build`: runs `expo export --platform <p>` in the project, maps the export's launch bundle and assets to artifacts, reads `runtimeVersion` and the public app config into `metadata.expoClient`.
- `adapter-react-native.build`: runs the React Native bundler + `hermesc` the way POC 2's publish script does, maps the `.hbc` and assets, reads the runtime ID from the app's config.
- `adapter-web.build` (toy): a folder with `index.html` → `launch`, everything else → `asset`, runtime ID from config. Served by `native-v1` (no device run needed for it).

### Proof

1. **Protocol parity tests** (Vitest, both platforms' requests): the new facades answer the same as POC 1's and POC 2's servers for the same release: headers, status codes, multipart shape, signature verification with the POC keys, directive bodies, Range behaviour. Where a POC 1/2 test can be pointed at the new routes, it is reused.
2. **Model tests:** publish → deployment moves; rollback → both facades return their directive; publish again → rollback cleared; artifacts deduplicate by hash; bad sets rejected.
3. **Adapter conformance suite** in `adapter-api`: every adapter, run on a fixture project, produces a set with one launch file, correct hashes and sizes, safe paths, a non-empty runtime ID. All three adapters run it.
4. **Device runs on the Android emulator** (one app at a time):
   - Expo SDK 58 app rebuilt with `updates.url = http://10.0.2.2:<port>/expo/v1/expo-demo/manifest`: `ota release` → app shows the new update; `ota rollback` → app back on embedded.
   - RN demo app rebuilt with `-PotaServerUrl=http://10.0.2.2:<port>/native/v1/rn-demo`: same two steps.
   - Evidence: logcat lines and screenshots, as in POC 1/2.
5. **Extensibility check:** `adapter-web` lands in its own commit; `git diff --stat <before>..<after> -- poc/ota-cli/src poc/release-api/src` must be empty. Only the new package, a config file and the lockfile change.

### Pass / fail

- **PASS** if both apps update and roll back from the one backend, all parity, model and conformance tests pass, and the extensibility diff is empty.
- Any field that had to be added to the tables or core for one framework is recorded as a finding with what it means for Phase 2.

### Write-up

`docs/research/poc/poc-4-release-model.md`: verdict, the model as built, what had to bend (if anything), parity table, device evidence, extensibility diff, MVP implications, open questions. ROADMAP gets a POC 4 outcome note under the Phase 1 table.

## Left to the builder

- Ports (avoid 4100/4200 so POC 1/2 servers can still run), table DDL details, migration tooling (plain SQL file is fine).
- How the Expo facade signs (port POC 1's `signing.ts` / `multipart.ts`) and how the native facade signs (port POC 2's `sign.ts`).
- How adapters run the framework tools (child processes), fixture projects for conformance tests (small, committed).
- The S3 client library and bucket name.
