#!/usr/bin/env bash
# Stops the production stack. Keeps its volumes (database and release files).
set -euo pipefail
cd "$(dirname "$0")"
PROJECT=${OTA_PROJECT:-ota-prod}
docker compose -p "$PROJECT" --env-file .env.prod -f compose.yml down
