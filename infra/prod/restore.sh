#!/usr/bin/env bash
# Restores a backup folder into a stack with EMPTY volumes (a fresh machine, or the restore test's
# throwaway stack): storage and database first, then the rest. Uses OTA_ENV_FILE (default .env.prod)
# whose secrets, OTA_SECRET_KEY above all, must be the ones the backup was taken with.
# Usage: infra/prod/restore.sh <backup dir>
set -euo pipefail
src=$(cd "$1" && pwd)
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ -f "$src/db.dump" ] || { echo "no db.dump in $src" >&2; exit 1; }
dc up -d --wait --no-build postgres s3
dc run --rm --no-deps s3-init >/dev/null
dc run --rm --no-deps db-init
# --clean drops what db-init's migrations created and recreates it from the dump, owners intact.
dc exec -T postgres pg_restore -U postgres -d ota_server --clean --if-exists --exit-on-error < "$src/db.dump"
rclone_s3 -v "$src/files:/data:ro" "$RCLONE_IMAGE" copy /data s3:ota-artifacts --quiet
dc up -d --wait --no-build
echo "✓ restored $src into $PROJECT"
