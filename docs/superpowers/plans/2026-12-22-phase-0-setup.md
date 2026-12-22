# Phase 0: Setup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pnpm monorepo where `docker compose up` starts the local platform, each package skeleton builds and has tests, both demo apps run on the emulator/simulator, and CI is green.

**Architecture:** pnpm workspaces + Turborepo orchestrate the TypeScript packages (server, cli, dashboard, sdk/react-native). Native SDKs (`sdk/android` Gradle, `sdk/ios` SwiftPM) and demo apps (`examples/*`) live alongside them and are built by their own toolchains, called from root scripts and CI. Local infrastructure is a single Compose file with healthchecks.

**Tech Stack:** Node 24 / pnpm 11 / Turborepo / TypeScript strict / ESLint (flat config) + Prettier / Vitest · NestJS + FastifyAdapter · commander (CLI) · Next.js (App Router) · Kotlin + Gradle + JUnit + ktlint · Swift Package + XCTest · Expo (latest SDK) · React Native CLI (latest) · Docker Compose: postgres:17, valkey/valkey:8, minio/minio, clickhouse/clickhouse-server · GitHub Actions.

**Spec:** [docs/superpowers/specs/2026-12-22-phase-0-setup-design.md](../specs/2026-12-22-phase-0-setup-design.md)

## Global Constraints

- Package scope `@ota/*`; the CLI binary is named `ota`.
- Layout exactly: `server/ cli/ dashboard/ sdk/{android,ios,react-native}/ examples/{expo-app,rn-app}/ poc/ infra/ docs/`.
- TypeScript `strict: true` in a shared `tsconfig.base.json`; every TS package extends it.
- No cloud accounts and no AWS SDK calls; everything runs locally.
- Use the latest stable versions at build time; pin exact versions in lockfiles (`pnpm-lock.yaml`, Gradle wrapper, `Package.resolved`).
- Node engine `>=20`; `.nvmrc` = `24`.
- No product features: no auth, schema, OTA logic or signing.

## Review Focus

1. **Docker isn't running** (as on this machine today): `ota doctor` must report "Docker daemon: not running" with a fix hint and exit code 1, not throw a stack trace. Covered by a test in Task 3.
2. **Host ports already in use** (5432, 6379, 9000, 8123 are common): Compose ports must be overridable via `infra/.env` (`OTA_PG_PORT` etc.), with defaults documented. Covered by Task 2's check script reading the same variables.
3. **Server started without Docker:** `/health` is liveness only and must return 200 without contacting Postgres. Covered by a test in Task 4.
4. **Missing Android SDK or Xcode** (e.g. a Linux CI runner or a teammate without Xcode): `ota doctor` reports each as "missing" with a hint, and still exits 1 rather than crashing. Covered in Task 3.
5. **Fresh clone:** `pnpm i && pnpm build && pnpm test` from a clean checkout must pass with no global installs beyond Node/pnpm. Covered by the CI TypeScript job in Task 9.

---

### Task 1: Root monorepo tooling

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc.json`, `.prettierignore`, `.gitignore`, `.nvmrc`, `.editorconfig`, `poc/README.md`

**Interfaces:**
- Produces: root scripts `build`, `test`, `lint`, `typecheck`, `dev` (all `turbo run <task>`), plus `infra:up`, `infra:down` and `infra:check`. Workspace globs: `server`, `cli`, `dashboard`, `sdk/react-native`. Each TS package defines `build`, `test`, `lint` and `typecheck` scripts.

- [ ] **Step 1:** Write the root files. `pnpm-workspace.yaml` lists the four TS packages (examples are added in Tasks 7–8). `.gitignore` covers `node_modules`, `dist`, `.turbo`, `.next`, `build/`, `.gradle/`, `DerivedData/`, `Pods/`, `*.keystore`, `.env`, `infra/.env`. `poc/README.md` states that the folder holds throwaway code that is never imported by product packages.
- [ ] **Step 2:** Run `pnpm install`. Expected: succeeds, and `pnpm-lock.yaml` is created.
- [ ] **Step 3:** Run `pnpm turbo run lint`. Expected: exits 0 ("no tasks" is fine before any packages exist).
- [ ] **Step 4:** Commit: `chore: monorepo tooling (pnpm, turbo, ts, eslint, prettier)`.

### Task 2: Local infrastructure (Docker Compose)

**Files:**
- Create: `infra/docker-compose.yml`, `infra/.env.example`, `infra/check.sh`, `infra/README.md`

**Interfaces:**
- Produces:
  - Services `postgres`, `valkey`, `minio`, `clickhouse`, each with a healthcheck.
  - Env vars with defaults: `OTA_PG_PORT=5432`, `OTA_VALKEY_PORT=6379`, `OTA_MINIO_PORT=9000`, `OTA_MINIO_CONSOLE_PORT=9001`, `OTA_CH_HTTP_PORT=8123`.
  - Credentials, local-only: postgres `ota/ota` with database `ota`; MinIO `otaadmin/otaadmin123`; ClickHouse user `ota`, password `ota`.
  - A MinIO bucket `ota-artifacts`, created by a one-shot `minio-init` service using `mc`.
  - `infra/check.sh` exits 0 only when every service reports `healthy`.

- [ ] **Step 1:** Write `infra/check.sh`. It sources `infra/.env` if present, runs `docker compose ps --format json`, and fails listing any service that isn't `healthy`. If the daemon is down, it prints "Docker daemon not running — start Docker Desktop" and exits 2.
- [ ] **Step 2:** Run `pnpm infra:check` before writing the Compose file. Expected: FAIL (no services).
- [ ] **Step 3:** Write `docker-compose.yml`: named volumes; healthchecks are `pg_isready`, `valkey-cli ping`, `curl -f /minio/health/live`, and `wget -qO- localhost:8123/ping`. Ports come from the env vars with defaults.
- [ ] **Step 4:** Run `pnpm infra:up && pnpm infra:check`. Expected: PASS, with 4 services healthy and the bucket `ota-artifacts` present (`docker compose run --rm minio-init mc ls local`). **Needs Docker Desktop running; ask the user if the daemon is down.**
- [ ] **Step 5:** Commit: `feat(infra): local postgres, valkey, minio, clickhouse via compose`.

### Task 3: CLI skeleton (`ota --version`, `ota doctor`)

**Files:**
- Create: `cli/package.json` (`name: @ota/cli`, `bin: { "ota": "dist/index.js" }`), `cli/tsconfig.json`, `cli/src/index.ts`, `cli/src/commands/doctor.ts`, `cli/src/doctor/checks.ts`, `cli/src/doctor/run.ts`
- Test: `cli/test/doctor.test.ts`, `cli/test/version.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type CheckStatus = 'ok' | 'warn' | 'missing' | 'fail';
  export interface CheckResult { name: string; status: CheckStatus; detail: string; hint?: string }
  export type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  export function runChecks(exec: Exec, env: NodeJS.ProcessEnv): Promise<CheckResult[]>;
  export function doctorExitCode(results: CheckResult[]): 0 | 1; // 1 if any 'fail' or 'missing'
  ```
- Checks, in order: `Node >= 20`, `pnpm`, `Docker CLI`, `Docker daemon` (`docker info`), `Java 17+`, `Android SDK` (`ANDROID_HOME` dir exists), `adb`, `Xcode` (`xcodebuild -version`, darwin only; elsewhere `warn` "macOS only"), `CocoaPods`.

- [ ] **Step 1: Write the failing tests**
  ```ts
  test('docker daemon down is reported, not thrown', async () => {
    const exec = fakeExec({ 'docker info': { code: 1, stderr: 'Cannot connect to the Docker daemon' } });
    const r = await runChecks(exec, env);
    expect(r.find(c => c.name === 'Docker daemon')).toMatchObject({ status: 'fail', hint: expect.stringMatching(/Docker Desktop/) });
    expect(doctorExitCode(r)).toBe(1);
  });
  test('missing ANDROID_HOME → missing with hint', ...);   // status 'missing'
  test('exec throwing ENOENT (binary not installed) → missing, no throw', ...);
  test('all ok → exit 0', ...);
  test('`ota --version` prints package.json version', ...); // spawn the built bin
  ```
- [ ] **Step 2:** Run `pnpm --filter @ota/cli test`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement with `commander`. The real `Exec` uses `node:child_process` `execFile`. `doctor` prints one aligned line per check (✓ / ! / ✗) and sets `process.exitCode`.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run `pnpm --filter @ota/cli build && node cli/dist/index.js doctor`. Expected: a table; exit 1 while Docker is down.
- [ ] **Step 5:** Commit: `feat(cli): ota --version and ota doctor`.

### Task 4: Server skeleton (`GET /health`)

**Files:**
- Create: `server/package.json` (`@ota/server`), `server/tsconfig.json`, `server/src/main.ts`, `server/src/app.module.ts`, `server/src/health/health.controller.ts`
- Test: `server/test/health.test.ts`

**Interfaces:**
- Produces: `createApp(): Promise<NestFastifyApplication>`, exported from `server/src/main.ts` (it doesn't listen). `GET /health` returns `200 { "status": "ok", "service": "ota-server", "version": "<package version>" }`. Port from `OTA_SERVER_PORT`, default `4000`.

- [ ] **Step 1:** Write the failing tests: `createApp()` then `app.inject({ method: 'GET', url: '/health' })` returns 200 with the body above. A second test sets `DATABASE_URL=postgres://nope:1/x` and still expects 200 (liveness never touches the DB).
- [ ] **Step 2:** Run `pnpm --filter @ota/server test`. Expected: FAIL.
- [ ] **Step 3:** Implement NestJS with `FastifyAdapter`. Vitest needs `unplugin-swc` (or equivalent) for decorator metadata.
- [ ] **Step 4:** Run the tests. Expected: PASS. Run `pnpm --filter @ota/server dev`, then `curl localhost:4000/health`. Expected: JSON with `"status":"ok"`.
- [ ] **Step 5:** Commit: `feat(server): nest+fastify skeleton with /health`.

### Task 5: Dashboard shell and React Native SDK stub

**Files:**
- Create: `dashboard/` (Next.js App Router, TypeScript, `@ota/dashboard`) with `app/page.tsx` showing the heading "OTA Platform" and the text "Phase 0 — nothing here yet"; `dashboard/test/page.test.tsx`
- Create: `sdk/react-native/package.json` (`@ota/react-native`), `src/index.ts` exporting `export const SDK_VERSION: string`, and `test/index.test.ts`

**Interfaces:**
- Produces: `SDK_VERSION`, equal to the package.json version, from `@ota/react-native`.

- [ ] **Step 1:** Write the failing tests: the page renders the heading "OTA Platform" (Vitest + Testing Library + jsdom), and `SDK_VERSION` matches `require('../package.json').version`.
- [ ] **Step 2:** Run `pnpm turbo run test --filter=@ota/dashboard --filter=@ota/react-native`. Expected: FAIL.
- [ ] **Step 3:** Implement both. For the dashboard, scaffold with `create-next-app` (no Tailwind decision needed yet), then remove the boilerplate.
- [ ] **Step 4:** Run the tests and `pnpm build` at the root. Expected: everything passes and the dashboard builds.
- [ ] **Step 5:** Commit: `feat: dashboard shell and react-native sdk stub`.

### Task 6: Native SDK skeletons (Android + iOS)

**Files:**
- Create: `sdk/android/` (Gradle wrapper, `settings.gradle.kts`, library module `ota-sdk`, package `dev.ota.sdk`), `ota-sdk/src/main/kotlin/dev/ota/sdk/OtaSdk.kt`, `ota-sdk/src/test/kotlin/dev/ota/sdk/OtaSdkTest.kt`
- Create: `sdk/ios/Package.swift` (product `OTASDK`, iOS 15+), `Sources/OTASDK/OTASDK.swift`, `Tests/OTASDKTests/OTASDKTests.swift`, `.swiftlint.yml`

**Interfaces:**
- Produces: Kotlin `object OtaSdk { const val VERSION: String = "0.0.0" }` and Swift `public enum OTASDK { public static let version = "0.0.0" }`.

- [ ] **Step 1:** Write the failing tests: `assertEquals("0.0.0", OtaSdk.VERSION)` and `XCTAssertEqual(OTASDK.version, "0.0.0")`.
- [ ] **Step 2:** Run `cd sdk/android && ./gradlew test` and `cd sdk/ios && swift test`. Expected: FAIL (compile error).
- [ ] **Step 3:** Implement both. Add the ktlint Gradle plugin, so `./gradlew ktlintCheck` runs.
- [ ] **Step 4:** Run `./gradlew test ktlintCheck` (expected PASS). Run `xcodebuild test -scheme OTASDK -destination 'platform=iOS Simulator,name=<an available iPhone>'` (expected PASS). Add root scripts `sdk:android:test` and `sdk:ios:test`.
- [ ] **Step 5:** Commit: `feat(sdk): android and ios library skeletons`.

### Task 7: Expo demo app

**Files:**
- Create: `examples/expo-app/` via `pnpm create expo-app@latest` (default template, TypeScript), with package name `@ota/example-expo`. Add it to `pnpm-workspace.yaml`.

- [ ] **Step 1:** Scaffold. Set `app.json` `name: "OTA Expo Example"`, `slug: ota-expo-example`, `ios.bundleIdentifier` and `android.package` both `dev.ota.example.expo`. Make Metro work inside the pnpm monorepo (`node-linker=hoisted` in `examples/expo-app/.npmrc`, or Expo's documented monorepo config, whichever the current Expo docs recommend).
- [ ] **Step 2:** Run `pnpm --filter @ota/example-expo exec expo prebuild --no-install && cd examples/expo-app/android && ./gradlew assembleDebug`. Expected: BUILD SUCCESSFUL. Then build iOS: `pod install` + `xcodebuild -workspace ... -sdk iphonesimulator build`. Expected: BUILD SUCCEEDED. The generated `android/` and `ios/` folders are gitignored (CNG).
- [ ] **Step 3:** Run on the emulator and simulator (`expo run:android`, `expo run:ios`). Expected: the app launches. **Ask the user to confirm on screen if no emulator is booted.**
- [ ] **Step 4:** Commit: `feat(examples): expo demo app`.

### Task 8: Bare React Native demo app

**Files:**
- Create: `examples/rn-app/` via `npx @react-native-community/cli@latest init OtaRnExample --directory examples/rn-app --skip-git-init`, with package name `@ota/example-rn` and bundle/package ID `dev.ota.example.rn`. Native folders are committed (bare workflow). Hermes and the New Architecture stay on (defaults).

- [ ] **Step 1:** Scaffold and add to the workspace with the same monorepo Metro handling as Task 7.
- [ ] **Step 2:** Run `cd examples/rn-app/android && ./gradlew assembleDebug` (expected BUILD SUCCESSFUL), and `cd ../ios && pod install && xcodebuild -workspace OtaRnExample.xcworkspace -scheme OtaRnExample -sdk iphonesimulator build` (expected BUILD SUCCEEDED).
- [ ] **Step 3:** Run `npx react-native run-android` and `run-ios`. Expected: the app launches.
- [ ] **Step 4:** Commit: `feat(examples): bare react native demo app`.

### Task 9: CI (GitHub Actions) and developer README

**Files:**
- Create: `.github/workflows/ci.yml`
- Modify: `README.md`, adding a "Develop locally" section: prerequisites (`ota doctor`), `pnpm i`, `pnpm infra:up`, `pnpm dev`, port overrides, and how to run each demo app.

**Interfaces:**
- Consumes: root scripts from Tasks 1, 2 and 6.
- Produces: three jobs, on push and pull request to `main`, with concurrency cancel-in-progress:
  - `typescript` (ubuntu): pnpm cache, then `pnpm i --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`. Also runs `docker compose -f infra/docker-compose.yml up -d --wait` followed by `infra/check.sh`.
  - `android` (ubuntu, Java 17): `sdk/android ./gradlew test ktlintCheck`, plus `examples/rn-app/android ./gradlew assembleDebug`.
  - `ios` (macos-latest): `sdk/ios swift test`, plus the `examples/rn-app` pod install and simulator build.

- [ ] **Step 1:** Write the workflow and README section.
- [ ] **Step 2:** Validate locally with `npx --yes action-validator .github/workflows/ci.yml` (or `actionlint` if installed). Expected: no errors.
- [ ] **Step 3:** Commit, then **ask the user before pushing** to `main`. After the push, check run status via the GitHub API. Expected: all three jobs green; fix and re-push until they are.
- [ ] **Step 4:** Commit any fixes: `ci: ...`.

---

## Phase 0 exit check (maps to the spec's "Done when")

| Spec criterion | Proven by |
|---|---|
| Compose: 4 services healthy | Task 2 Step 4, and the CI `typescript` job |
| `GET /health` OK | Task 4 tests + curl |
| `ota doctor` runs | Task 3 tests + manual run |
| Both demo apps launch | Tasks 7–8, Step 3 |
| CI green on `main` | Task 9 Step 3 |
