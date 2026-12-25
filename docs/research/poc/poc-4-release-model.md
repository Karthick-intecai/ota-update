# POC 4: One Release Model, Two Device Protocols, Pluggable CLI

**Verdict: PASS.** One release model in Postgres (plus content-addressed blobs in SeaweedFS) feeds both the stock `expo-updates` client and POC 2's React Native engine. A third framework adapter was added without touching the CLI core or the backend.

- Spec: [`2026-12-24-poc-4-release-model-design.md`](../../superpowers/specs/2026-12-24-poc-4-release-model-design.md)
- Plan: [`2026-12-24-poc-4-release-model.md`](../../superpowers/plans/2026-12-24-poc-4-release-model.md)
- Code: `poc/adapter-api`, `poc/release-api`, `poc/ota-cli`, `poc/adapter-expo`, `poc/adapter-react-native`, `poc/adapter-web`

| Pass criterion (spec) | Result | Evidence |
|---|---|---|
| One release row served correctly by both facades | ✅ | `poc/release-api/test/one-record.test.ts` |
| Both real apps update and roll back from the one backend | ✅ 8/8 device checks | [`poc-4-results.csv`](poc-4-results.csv), [`poc-4-evidence/`](poc-4-evidence/) |
| Parity, model and conformance tests pass | ✅ 99 tests in 6 packages | see [Tests](#tests) |
| A new adapter needs no CLI-core or backend change | ✅ empty diff | [`extensibility-diff.log`](poc-4-evidence/extensibility-diff.log) |

## The model as built

Four tables, no framework fields (`poc/release-api/src/schema.sql`):

| Table | Columns |
|---|---|
| `apps` | `id`, `name` |
| `releases` | `id` (uuid), `app_id`, `platform` (`android`\|`ios`), `runtime_id` (opaque, equality only), `adapter_id`, `created_at`, `metadata` (jsonb, opaque to the core) |
| `artifacts` | `release_id`, `ord`, `role` (`launch`\|`asset`), `path`, `sha256` (hex), `size`, `content_type` |
| `deployments` | `app_id`, `channel` (`production`), `platform`, `runtime_id`, `release_id`, `rolled_back_to_embedded_at`, `updated_at` |

- Blob bytes live at `blobs/<sha256>` in bucket `ota-artifacts`. The CLI uploads only the hashes the server lacks (`HEAD` then `PUT`).
- Publishing points the deployment at the new release and clears any rollback. A rollback stamps `rolled_back_to_embedded_at`.
- **Metadata keys each facade reads:**
  - **Expo facade:** `metadata.expoClient` only (served as `extra.expoClient`, `{}` when absent).
  - **Native facade:** none.
  - **Core and admin API:** none.
- **The two facades share nothing but the model.** Each signs its own reply:
  - **Expo:** RSA `rsa-v1_5-sha256` (POC 1's key), in the `expo-signature` header of the multipart part.
  - **Native:** Ed25519 (POC 2's key), in the envelope `signature`.

## What had to bend (findings)

1. **The native routes carry the engine's path suffix.** The unchanged engine appends `/api/manifest`, `/api/assets` and `/api/poc/fault` to its configured URL, so the facade serves `/native/v1/:app/api/...`. That bakes the engine's path layout into the server's routes. For the MVP, version the engine's URL scheme together with the facade.
2. **The Expo asset `key` changed from POC 1's MD5 to the SHA-256 hex.** The real client accepted it for the launch bundle *and* for a non-bundle asset. Each Expo release carried a new 16×16 PNG (`assets/poc4-badge.png`), and the client downloaded it from the facade for D1 and D3 ([`server-requests.log`](poc-4-evidence/server-requests.log)). That exercised `fileExtension`, `contentType`, `key` and the asset URL. A first Expo run with the launch bundle only (run 3) also passed 4/4. The final review pointed out it never touched a non-bundle asset, so it is kept in [`run3-expo-bundle-only/`](poc-4-evidence/run3-expo-bundle-only/) and run 4 replaced it.
3. **The rollback directive's time is now the stored rollback time.** POC 1 and POC 2 used the request time. It stays the same across polls, and a later release is newer than it, so re-release after rollback works on both clients (D3).
4. **Publishing also checks each file's claimed size against the stored blob.** The native engine checks sizes, so a wrong size would otherwise fail on the device.
5. **`artifacts.ord` keeps the adapter's file order.** It's framework-neutral, and the spec's DDL didn't have it.
6. **Expo runtime-version policies aren't supported** (`adapter-expo` needs a plain string). Our test app uses `poc-1`. The MVP must support policies.
7. **Adapters published as packages must ship compiled JavaScript.** Node won't strip TypeScript types under `node_modules`. The CLI test loads a plain-JS adapter package; the POC's own adapters are loaded by path.
8. **Device networking.** These are emulator setup issues, not model issues:
   - On the API 37 emulator, app traffic to `10.0.2.2:4300` timed out, though the shell reached it (run 1, [`run1-10.0.2.2/`](poc-4-evidence/run1-10.0.2.2/)).
   - A LAN-IP build broke when the Mac slept and woke on another network (run 2, [`run2-lan-ip-slept/`](poc-4-evidence/run2-lan-ip-slept/)). Its React Native D0–D2 had passed.
   - The runs that count use `adb reverse tcp:4300 tcp:4300` with `http://127.0.0.1:4300`: React Native from run 3, Expo from run 4 (run 3 plus the badge image).

## Parity with POC 1 and POC 2

| Behaviour | Expo facade test (`expo.test.ts`) | Native facade test (`native.test.ts`) |
|---|---|---|
| Signed update for the deployed release | `serves a signed multipart manifest built from the release` | `serves a signed update envelope for the deployed release` |
| Wire shape matches the old server or engine | multipart parts `manifest` + `extensions`, `expo-protocol-version: 1`, Base64URL hashes | `has the same keys and types as the shared engine vector` (`sdk/test-vectors/manifests.json`) |
| Already current | `says noUpdateAvailable when the device runs the release (id compared without case)` | `answers 204 when the device already runs the release` |
| Rollback directive, signed | `serves a signed rollBackToEmbedded directive with the rollback time` | `serves a signed rollBackToEmbedded directive after a rollback` |
| Other runtime or platform never served | `says noUpdateAvailable when nothing is deployed for that runtime or platform` | `never serves another runtime or platform` |
| Bad input | `refuses a bad platform or missing runtime` | `refuses a bad platform or missing runtime` |
| Assets: only listed files, no traversal | `404s anything that is not an artifact of that release` | `404s anything that is not an artifact of that release` |
| Resumable download | n/a (Expo client doesn't resume) | `serves a listed file, whole and from an offset`, `answers 416 for an offset past the end` |
| Unsigned when not asked | `does not sign when the client does not ask` | n/a (always signed) |

**Not ported (non-goals):** bsdiff patches (POC 3 settled them), and POC 1/2's fault switches (tamper, truncate, throttle). The fault probe answers `{ "point": null }`.

## One record, both protocols

`one-record.test.ts` publishes **one** release (a launch file plus a PNG, with `metadata.expoClient`) and fetches that row through both facades:

- The Expo manifest verifies with the RSA certificate.
- The native envelope verifies with the Ed25519 key.
- Both carry the same release id.
- Expo's Base64URL hashes equal the native hex hashes re-encoded.
- Every file downloads byte-identically from both asset routes.

## Device runs (Android 17 emulator: React Native run 3, Expo run 4)

Each app was built once (release, x86_64) and pointed at the facade. Then `poc/release-api/demo/device-run.sh <rn|expo>` drove these steps through `ota-poc`:

- **D0:** fresh install, showing the built-in bundle.
- **D1:** release, then cold starts until the new label shows.
- **D2:** rollback.
- **D3:** a new release after the rollback.

The script reads the on-screen `BUNDLE:` label (and for Expo the `UPDATE:` id) from the UI tree.

| App | D0 built-in | D1 release | D2 rollback | D3 re-release |
|---|---|---|---|---|
| React Native (`native-v1`) | PASS (1 launch) | PASS (2) | PASS (2) | PASS (2) |
| Expo SDK 58 (`expo-updates-v1`) | PASS (2) | PASS (2) | PASS (2) | PASS (2) |

- "Launches" counts cold starts until the result showed. Two is expected: the first launch downloads in the background, and the next one applies the update. Expo D0 needed 2 because the first launch was still drawing when the screen was read: a System UI "not responding" dialog was dismissed while the Mac was under load.
- **Expo:** the screen showed `UPDATE: <the release id the CLI printed>`, and `EMBEDDED: false`, for D1 and D3 ([`expo-D1-release.screen.txt`](poc-4-evidence/expo-D1-release.screen.txt)). Each release had 2 files, the bundle and the badge image ([`expo-cli.log`](poc-4-evidence/expo-cli.log)), and the client fetched both.
- **React Native:** the engine's log shows `OTA_LAUNCH id=<release> pending=PendingLaunch → OTA_RENDERED → OTA_HEALTHY` ([`rn-D1-release.logcat.txt`](poc-4-evidence/rn-D1-release.logcat.txt)).
- The server's view of these runs (React Native from run 3, Expo from run 4) is in [`server-requests.log`](poc-4-evidence/server-requests.log).
- The `results.csv` files in the `run1-*`, `run2-*` and `run3-expo-bundle-only` folders point at top-level evidence paths that later runs overwrote. Their own screenshots and logs are inside each folder.

## Extensibility

`adapter-web` (a site folder, with `index.html` as the launch file) was added in its own commit, after Tasks 1–8:

- `git diff --stat BEFORE..AFTER -- poc/ota-cli/src poc/release-api/src` is **empty**. The commit adds only the new package, a demo config, `pnpm-workspace.yaml` and `pnpm-lock.yaml` ([log](poc-4-evidence/extensibility-diff.log)).
- Its test publishes through the unchanged CLI and fetches the release through `native-v1`: signature verified, every file's SHA-256 matching.
- `poc/ota-cli/test/cli.test.ts` → `never names a framework` fails if any CLI-core file mentions `expo`, `react-native`, `hermes` or `web`.

## Tests

| Package | Tests | What they cover |
|---|---|---|
| `adapter-api` | 25 | artifact-set rules (one launch, safe paths, hashes, sizes, duplicates), `describeFile`, conformance check |
| `release-api` | 48 | model in real Postgres, blobs in real SeaweedFS, admin API, both facades, one-record |
| `ota-cli` | 10 | release/rollback through a live server, blob dedup, adapter loading by path and by package, API-version and bad-set refusals, framework-free core |
| `adapter-expo` | 6 | conformance on both platforms, export mapping, policy refusal |
| `adapter-react-native` | 7 | conformance on both platforms, runtime from AndroidManifest / Info.plist, bundle mapping |
| `adapter-web` | 3 | conformance, end-to-end through the unchanged CLI and backend |

CI now starts Postgres and SeaweedFS before `pnpm test`, so the database-backed tests run on every pull request. There are no silent skips: without the services, the helper fails with the command to start them.

## MVP implications (Phase 2)

1. **Backend core:** keep the four-table shape under organizations and projects. `runtime_id` stays opaque, and `metadata` stays opaque to the core: only a facade reads a key, and only its own.
2. **Release pipeline:**
   - The release record is framework-neutral and blobs are content-addressed, so uploads deduplicate across releases for free.
   - Add the sequence number and expiry to both signed replies.
   - Keep the size check at publish.
3. **Expo adapter:**
   - The facade is 135 lines on top of the model (`facade-expo.ts` 109 + `multipart.ts` 26).
   - Rebuild it with patches (POC 3), runtime-version policies, and a stored rollback time (as here).
4. **CLI:** the adapter contract held. Ship adapters as compiled npm packages, and keep the core's framework-free test.
5. **RN engine:** version the engine's URL layout together with `native-v1` (finding 1).
6. **Open question: signing keys.** The roadmap says keys stay with the customer (the CLI or CI signs). In this POC the **server** signs each protocol's reply from the shared record, which is what lets one record serve both protocols. With customer-held keys, the CLI would have to produce both signed manifests (RSA for Expo, Ed25519 for native) at publish time. The record would then store those signed bytes per protocol, rather than having the facades build them. Decide this before the release pipeline is designed.

## Open questions

- The signing-key placement above.
- **iOS:** not run here (the spec limits devices to the Android emulator). The facades are platform-agnostic, and the model tests cover `ios` rows.
- **Multiple channels:** the model has the `channel` column, but only `production` is used.
