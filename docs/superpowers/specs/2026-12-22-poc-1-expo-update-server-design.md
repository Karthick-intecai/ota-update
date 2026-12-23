# POC 1: Expo update server (design)

Date: 2026-12-22 · Phase 1, POC 1 of 4 (see `docs/ROADMAP.md`) · Status: approved in conversation

## Intent

We need a clear yes or no, with evidence, on this question: **can our own server replace EAS Update for a stock Expo app, with no changes to the Expo client?** The OTA MVP (Phase 2) depends on the answer. This is a proof of concept. Its code is throwaway and lives in `poc/`, and what we keep is the results write-up.

## Pass criteria (from the roadmap)

A stock `expo-updates` client, talking to our TypeScript server:
1. installs an update
2. applies bsdiff patches
3. verifies RSA signatures, and rejects an update whose signature was tampered with
4. rolls back

This must hold on Android and iOS, across 2–3 Expo SDK versions.

## Goals

- **Server:** a minimal server that speaks Expo Updates protocol v1. It serves manifests and assets, signs manifests, serves directives (`rollBackToEmbedded`, `noUpdateAvailable`) and serves bsdiff patches for the launch asset.
- **Publish script:** turns `expo export` output into an update the server can serve.
- **Six experiments,** each recorded as pass or fail, per SDK version and platform:
  - **E1:** a normal update installs and runs.
  - **E2:** a tampered signature is rejected, and the app keeps running its current bundle.
  - **E3:** the patch is requested and applied rather than the full bundle. Record patch size against full bundle size.
  - **E4:** the `rollBackToEmbedded` directive returns the app to its built-in bundle.
  - **E5:** an update that crashes on launch is undone automatically by expo-updates' own error recovery.
  - **E6:** with the server down, the app still launches, using its cached or embedded bundle.
- **Results write-up** in `docs/research/poc/poc-1-expo-update-server.md`. It gives a pass or fail per criterion, the full test matrix, patch sizes, and any Expo behaviour we relied on that isn't in Expo's published spec.

## Non-goals

- Production server quality, multi-tenancy, a database, auth, the dashboard, or the CDN.
- Our own release model. That's POC 4: it decides how one release record feeds both Expo and the RN engine.
- Real phones and the VM. Everything runs on the Mac, against the Android emulator and the iOS simulator.
- Asset (image or font) patching. Expo only patches the launch asset.

## Anti-goals

- **Forking or patching `expo-updates`.** The client must be stock; any change to it fails the POC.
- **Turning off client safety checks to get a pass.** Code signing must be on, and anti-bricking must stay on.
- **Claiming support for an SDK version or platform we didn't test.**

## Constraints

- **Release builds only:** expo-updates doesn't check for updates in development builds, so every experiment uses a release build.
- **Protocol sources:**
  - The update protocol is published: https://docs.expo.dev/technical-specs/expo-updates-1/
  - The bsdiff extension is **not** in the spec. Verified in the `expo-updates@58.0.24` source (`android/.../loader/FileDownloader.kt`, `ios/EXUpdates/AppLoader/FileDownloader.swift`):
    - When downloading the launch asset, the client sends `A-IM: bsdiff`, plus the `Expo-Current-Update-Id` of the bundle it's running.
    - The server answers with status `226`, or a response header `im: bsdiff`. Either way it must include an `expo-base-update-id` header, and the body is a bsdiff patch.
    - The client rejects the patch unless `expo-base-update-id` equals the update it launched. It then applies the patch and checks the result against the manifest hash.
    - This is on by default (`enableBsdiffPatchSupport` defaults to `true`). Whether older SDKs have it at all is an E3 finding.
- **Reference:** Expo's MIT-licensed `expo/custom-expo-updates-server` is a reference implementation. We may read it, and we write our own.
- **Machine load:** native builds overload this Mac when run in parallel, so run builds one at a time.

## Approaches considered

1. **Our own small server in `poc/expo-server` (chosen).** It tests exactly what the product will need, and it's small enough to build in days.
2. **Run Expo's reference server unchanged.** This proves the client works, but not that *we* can build it. It also has no patch support, so it can't answer criterion 2.
3. **Build it into `server/` (the real NestJS app).** That mixes throwaway code into the product before POC 4 designs the release model. Rejected.

## Decided in conversation

- POCs run one at a time, in roadmap order, and this one goes first.
- Throwaway code goes in `poc/`.
- The server is TypeScript on Fastify.
- The demo app reaches the server on the Mac's local network IP, and has a test signing certificate built in.
- There are three Expo SDK versions: 58, the current one, which `examples/expo-app` uses, plus two older ones as throwaway apps.
- Testing uses the Android emulator and the iOS simulator. The VM comes later, for real phones.
- Size is about 1.5–2 weeks.

## Left to the builder

- **Port and paths.** Suggested: port 4100, with updates stored on disk under `poc/expo-server/updates/`.
- **The patch tool.** Use Homebrew's `bsdiff`, because macOS ships only `bspatch`.
- **Whether the POC apps are copies or new apps.** `examples/expo-app` stays untouched, because it's a long-lived test host. The POC apps go under `poc/expo-apps/`.
- **How a tampered signature or a rollback is triggered for an experiment.** For example, a server flag or an admin route.
