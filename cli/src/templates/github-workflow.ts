export type PackageManager = 'npm' | 'pnpm' | 'yarn';

const INSTALL: Record<PackageManager, string> = {
  npm: 'npm ci',
  pnpm: 'corepack enable && pnpm install --frozen-lockfile',
  yarn: 'corepack enable && yarn install --frozen-lockfile',
};

/** `.github/workflows/ota-release.yml`: on push to `branch`, release every platform and deploy. */
export function githubWorkflow(o: {
  cliRef: string;
  branch: string;
  deploy: string;
  packageManager: PackageManager;
  /** The app's folder relative to the repo root ('.' when ota.json is at the root). */
  appDir: string;
}): string {
  return `# Written by \`ota ci github\`. Releases this app on every push to ${o.branch}.
name: OTA release

on:
  push:
    branches: [${o.branch}]
  workflow_dispatch:

# One release at a time, in push order: a slower older run must not deploy after a newer one.
concurrency:
  group: ota-release-\${{ github.ref }}
  cancel-in-progress: false

permissions:
  contents: read

env:
  # The OTA CLI isn't on npm yet: it is built from the ota-update repo at this commit.
  OTA_CLI_REF: ${o.cliRef}

jobs:
  release:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: ${o.appDir}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Install the app
        run: ${INSTALL[o.packageManager]}
      - name: Get the OTA CLI
        uses: actions/checkout@v4
        with:
          repository: Karthick-intecai/ota-update
          ref: \${{ env.OTA_CLI_REF }}
          path: .ota-cli
      - name: Build the OTA CLI
        working-directory: \${{ github.workspace }}/.ota-cli
        run: corepack enable && pnpm install --frozen-lockfile --filter @ota/cli... && pnpm --filter @ota/cli build
      # Once @ota/cli is published, replace the two steps above and this command with:
      #   npx @ota/cli release --deploy ${o.deploy}
      - name: Release
        run: node "$GITHUB_WORKSPACE/.ota-cli/cli/dist/index.js" release --deploy ${o.deploy}
        env:
          OTA_TOKEN: \${{ secrets.OTA_TOKEN }}
          OTA_SIGNING_KEY: \${{ secrets.OTA_SIGNING_KEY }}
`;
}
