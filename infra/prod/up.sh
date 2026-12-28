#!/usr/bin/env bash
# Builds and starts the production stack, waits until every service is healthy, prints the URLs.
# Safe to re-run: secrets are kept, db-init only applies new migrations.
# Usage: infra/prod/up.sh [extra docker compose up args]
set -euo pipefail
cd "$(dirname "$0")"
bash setup.sh
set -a; . ./.env.prod; set +a
PROJECT=${OTA_PROJECT:-ota-prod}
docker compose -p "$PROJECT" --env-file .env.prod -f compose.yml build
docker compose -p "$PROJECT" --env-file .env.prod -f compose.yml up -d --wait --remove-orphans "$@"
P=${OTA_PUBLIC_SCHEME}://; S=${OTA_PUBLIC_PORT_SUFFIX}
cat <<URLS
✓ $PROJECT is up
  dashboard  ${P}app.${OTA_DOMAIN}${S}
  api        ${P}api.${OTA_DOMAIN}${S}
  docs       ${P}docs.${OTA_DOMAIN}${S}
  mail       http://127.0.0.1:${OTA_MAIL_UI_PORT:-8026}
URLS
