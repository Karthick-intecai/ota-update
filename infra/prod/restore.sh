#!/usr/bin/env bash
# Restores a backup folder into a stack with EMPTY volumes: a fresh machine, or a throwaway test
# stack. Copy the old .env.prod in first (its OTA_SECRET_KEY decrypts two-factor secrets), or point
# OTA_ENV_FILE at it. Builds the images unless OTA_RESTORE_NO_BUILD=1 (the tests reuse them).
# Order: roles + empty database → pg_restore → the normal db-init, so a backup older than the
# image ends at the image's migration level. Refuses a stack that already holds data, unless
# --force (then the dump replaces what is there).
# Usage: infra/prod/restore.sh <backup dir> [--force]
set -euo pipefail
src=$(cd "$1" && pwd)
force=${2:-}
[ -f "$src/db.dump" ] || { echo "no db.dump in $src" >&2; exit 1; }
bash "$(dirname "${BASH_SOURCE[0]}")/setup.sh" >/dev/null
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ "${OTA_RESTORE_NO_BUILD:-}" = 1 ] || dc build
dc up -d --wait --no-build postgres s3
dc run --rm --no-deps s3-init >/dev/null
dc run --rm --no-deps -e OTA_INIT_SKIP_MIGRATIONS=1 db-init

tables=$(dc exec -T postgres psql -U postgres -d ota_server -tAc \
  "select count(*) from information_schema.tables where table_schema in ('public', 'drizzle')")
files=$(rclone_s3 "$RCLONE_IMAGE" lsf s3:ota-artifacts --max-depth 1 | head -1)
if { [ "$tables" != 0 ] || [ -n "$files" ]; } && [ "$force" != --force ]; then
  echo "refusing to restore: $PROJECT already holds data ($tables tables${files:+, files in storage})." >&2
  echo "Restore into empty volumes, or pass --force to replace it." >&2
  exit 1
fi
dc stop server dashboard caddy >/dev/null 2>&1 || true
clean=(); [ "$tables" != 0 ] && clean=(--clean --if-exists)
dc exec -T postgres pg_restore -U postgres -d ota_server ${clean[@]+"${clean[@]}"} --exit-on-error < "$src/db.dump"
dc run --rm --no-deps db-init
rclone_s3 -v "$src/files:/data:ro" "$RCLONE_IMAGE" copy /data s3:ota-artifacts --quiet
# The key safe: a snapshot goes into a fresh (uninitialized) OpenBao. A throwaway init (1 share,
# discarded) lets us load it; the loaded data is the old cluster's, sealed with the OLD shares.
if [ -f "$src/openbao.snap" ]; then
  dc up -d --wait --no-build openbao </dev/null
  if [ "$(bao_state)" = uninitialized ]; then
    tmp=$(dc exec -T openbao bao operator init -format=json -key-shares=1 -key-threshold=1 </dev/null)
    share=$(OTA_J=$tmp python3 -c 'import json,os;print(json.loads(os.environ["OTA_J"])["unseal_keys_b64"][0])')
    root=$(OTA_J=$tmp python3 -c 'import json,os;print(json.loads(os.environ["OTA_J"])["root_token"])')
    unset tmp
    printf '%s\n' "$share" | bao_unseal_share >/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do [ "$(bao_state)" = ok ] && break; sleep 1; done
    { printf '%s\n' "$root"; cat "$src/openbao.snap"; } | dc exec -T openbao sh -c \
      'IFS= read -r BAO_TOKEN; export BAO_TOKEN; f=$(mktemp); cat > "$f"; bao operator raft snapshot restore -force "$f"; s=$?; rm -f "$f"; exit $s'
    unset share root
    # OpenBao reads the restored seal configuration (the original shares) only on a fresh start.
    dc restart openbao >/dev/null 2>&1 </dev/null
    for _ in $(seq 1 30); do [ "$(bao_state)" = sealed ] && break; sleep 1; done
    echo "✓ key safe restored from openbao.snap: it is sealed with the ORIGINAL shares: run infra/prod/unseal.sh"
  else
    echo "! key safe already initialized here: openbao.snap NOT restored (restore into an empty openbao volume)" >&2
  fi
fi
dc up -d --wait --no-build
echo "✓ restored $src into $PROJECT"
