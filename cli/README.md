# `ota` — the OTA platform CLI

Publishes signed over-the-air updates for Expo and bare React Native apps. Signing keys stay on
your machine (or in your CI's secrets): the server only ever sees public keys and signed bytes.

## Install (until it is on npm)

```sh
git clone https://github.com/Karthick-intecai/ota-update.git
cd ota-update && pnpm install && pnpm --filter @ota/cli build
alias ota="node $PWD/cli/dist/index.js"     # or: cd cli && pnpm link --global
```

Node 22.13 or later.

## First release

Run these in your app's folder:

```sh
ota login --server https://ota.example.com   # approve in the browser; the token is saved in ~/.config/ota (mode 0600)
ota init                                     # pick org, project and app (or --org --project --app --create); writes ota.json
ota keys init                                # creates keys/ota-main-*.pem, git-ignores the private key, registers the public key
```

**Expo:** `ota init` prints an `updates` block (update URL, `codeSigningCertificate`,
`codeSigningMetadata`). Put it in `app.json` / `app.config`, set `runtimeVersion` to a plain string,
then run `npx expo prebuild` and make a new store build: the URL and certificate are baked into the app.

**React Native:** set the runtime in `ota.json` (`"runtimeVersion": "1.0.0"`) or in the native project
(`dev.ota.runtimeVersion` meta-data / `OTARuntimeVersion`). The on-device engine arrives in build 5.

Then:

```sh
ota doctor                                   # checks login, the key, and (Expo) that config and prebuild match
ota release --deploy production              # builds, uploads only new files, signs here, commits, deploys at 100%
```

## Commands

| Command | What it does |
|---|---|
| `ota login [--server <url>] [--no-browser]` / `ota logout` | Browser login (device flow); saves or deletes the token. |
| `ota init [--org --project --app --create --platforms android,ios --force]` | Connects the folder to an app; writes `ota.json`. |
| `ota keys init` | Creates `ota.json`'s `signing.keyId` key and registers its public key. |
| `ota keys list` | The app's keys on the server. |
| `ota keys rotate --key-id <new>` | New key; future releases sign with it. Ship a store build with the new public key/certificate first. |
| `ota release [--platform] [--deploy <env>[/<channel>]] [--rollout N] [--message <text>] [--from <dir>] [--runtime-version <v>]` | Releases every platform (or one). Prints `<platform> <release id>` per release. If any platform fails, nothing is deployed. `--from` uses a finished `expo export` / `react-native bundle` folder. `--runtime-version` labels the release for phones on that runtime instead of the project's own (it warns when they differ: only the label changes, so the code must have been built for that runtime). |
| `ota deploy <release-id> [--env --channel --rollout N]` | Points a channel at a release (platform and runtime come from the release). |
| `ota rollout <N>` / `ota pause` / `ota resume` / `ota rollback` | Change the current deployment. Flags: `--env` (production), `--channel` (default), `--platform` (all), `--runtime` (the app's). Each prints the deployment after the change. |
| `ota doctor` | Tool checks, plus project checks inside a folder with `ota.json`. |
| `ota ci github [--env production] [--branch main] [--force]` | Writes `.github/workflows/ota-release.yml` and lists the two secrets to add. |

## CI

`ota ci github` writes a workflow that runs `ota release --deploy <env>` on every push. It needs two
repository secrets:

- `OTA_TOKEN`: a CI token with `read` + `publish` on the environment. Create it in the dashboard
  (project → **CI tokens**); it is shown once. For safety, creating one needs a dashboard sign-in
  from the last 15 minutes, and the CLI's login token can't create one.
- `OTA_SIGNING_KEY`: the private key file's contents (`gh secret set OTA_SIGNING_KEY < keys/ota-main-private.pem`).

Commit the public key and (Expo) the certificate; never the private key.

## Environment variables

| Variable | Use |
|---|---|
| `OTA_TOKEN` | A token (personal or CI) instead of the saved login. |
| `OTA_SIGNING_KEY` | The private key PEM text instead of `ota.json`'s key file. |
| `OTA_SERVER` | Replaces `ota.json`'s server. |
| `OTA_EXPO_CONFIG_FILE` | A JSON file used instead of running `npx expo config`. |

Exit code 1 on any failure; data on stdout, progress and errors on stderr.
