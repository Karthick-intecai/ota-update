#!/usr/bin/env bash
# Backs up the production stack into infra/prod/backups/<UTC time>/: a pg_dump of the server
# database (recovery keys included), the release-file bucket, an OpenBao Raft snapshot
# (openbao.snap: encrypted by OpenBao itself, useless without 2 unseal shares) and manifest.json.
# Keeps the newest 7. With OTA_OFFSITE_REMOTE set, also copies the backup off the machine,
# encrypted by rclone crypt with OTA_BACKUP_PASSWORD, and keeps 30 days there.
# Renews the key safe tokens (periodic, 1 year). Prints the backup folder.
# Exit 2: the local backup is written but something is missing (sealed key safe, off-site copy
# failed): cron mails/logs it. Restore needs the same .env.prod: keep a copy of it offline.
set -euo pipefail
# Dumps hold password hashes, emails and sessions: only this user may read them.
umask 077
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
KEEP=${OTA_BACKUP_KEEP:-7}
mkdir -p backups
chmod 700 backups
dir="backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$dir/files"
dc exec -T postgres pg_dump -U postgres -Fc ota_server > "$dir/db.dump"
rclone_s3 -v "$(pwd)/$dir/files:/data" "$RCLONE_IMAGE" sync s3:ota-artifacts /data --quiet
warn=0
note() { echo "! $1" >&2; warn=1; }

# Key safe: snapshot (the backup token may only read snapshots) and renew both tokens.
bao=false
if [ -n "${OTA_BAO_BACKUP_TOKEN:-}" ]; then
  if [ "$(bao_state)" = ok ]; then
    printf '%s\n' "$OTA_BAO_BACKUP_TOKEN" | dc exec -T openbao sh -c \
      'IFS= read -r BAO_TOKEN; export BAO_TOKEN; f=$(mktemp); bao operator raft snapshot save "$f" >/dev/null && cat "$f"; s=$?; rm -f "$f"; exit $s' \
      > "$dir/openbao.snap" && [ -s "$dir/openbao.snap" ] && bao=true || { rm -f "$dir/openbao.snap"; note "OpenBao snapshot failed"; }
    for t in "$OTA_BAO_BACKUP_TOKEN" "${OTA_KEY_SAFE_TOKEN:-}"; do
      [ -z "$t" ] || printf '%s\n' "$t" | bao_as token renew >/dev/null 2>&1 || note "a key safe token did not renew"
    done
  else
    note "key safe is $(bao_state): no OpenBao snapshot in this backup (run infra/prod/unseal.sh)"
  fi
fi
count() { dc exec -T postgres psql -U postgres -d ota_server -tAc "$1" </dev/null; }
users=$(count 'select count(*) from "user"')
apps=$(count 'select count(*) from apps')
releases=$(count "select count(*) from releases where status = 'committed'")
recovery=$(count "select count(*) from recovery_keys where status = 'active'")
managed=$(count "select count(*) from app_keys where custody = 'managed' and status = 'active'")
level=$(dc exec -T postgres psql -U postgres -d ota_server -tAc \
  "select count(*) || ' migrations, last ' || max(created_at) from drizzle.__drizzle_migrations")
files=$(find "$dir/files" -type f | wc -l | tr -d ' ')
dump=$(wc -c < "$dir/db.dump" | tr -d ' ')
cat > "$dir/manifest.json" <<JSON
{ "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "project": "$PROJECT", "dumpBytes": $dump,
  "files": $files, "migrationLevel": "$level", "openbao": $bao,
  "counts": { "users": $users, "apps": $apps, "releases": $releases, "recoveryKeys": $recovery,
              "managedKeys": $managed } }
JSON
# Prune: keep the newest $KEEP folders (names sort by time).
ls -1d backups/*/ | sort | awk -v k="$KEEP" '{a[NR]=$0} END {for (i = 1; i <= NR - k; i++) print a[i]}' |
  while IFS= read -r old; do rm -rf "$old"; done

# Off-site copy: OTA_OFFSITE_REMOTE=s3 (any S3-compatible storage: Backblaze B2, Cloudflare R2, ...;
# OFFSITE_S3_* settings) or an absolute folder (a mounted disk; the tests use a temp folder). Encrypted file contents and names (rclone crypt).
if [ -n "${OTA_OFFSITE_REMOTE:-}" ]; then
  if [ -z "${OTA_BACKUP_PASSWORD:-}" ]; then note "OTA_OFFSITE_REMOTE set but OTA_BACKUP_PASSWORD empty: no off-site copy"
  else
    cfg=$(mktemp); trap 'rm -f "$cfg"' EXIT
    obscured=$(printf '%s' "$OTA_BACKUP_PASSWORD" | docker run --rm -i "$RCLONE_IMAGE" obscure -)
    mounts=(-v "$(pwd)/$dir:/backup:ro")
    case "$OTA_OFFSITE_REMOTE" in
      s3) { echo "RCLONE_CONFIG_REMOTE_TYPE=s3"; echo "RCLONE_CONFIG_REMOTE_PROVIDER=${OFFSITE_S3_PROVIDER:-Other}"
            echo "RCLONE_CONFIG_REMOTE_ENDPOINT=${OFFSITE_S3_ENDPOINT:-}"; echo "RCLONE_CONFIG_REMOTE_REGION=${OFFSITE_S3_REGION:-auto}"
            echo "RCLONE_CONFIG_REMOTE_ACCESS_KEY_ID=${OFFSITE_S3_ACCESS_KEY_ID:-}"
            echo "RCLONE_CONFIG_REMOTE_SECRET_ACCESS_KEY=${OFFSITE_S3_SECRET_ACCESS_KEY:-}"
            echo "RCLONE_CONFIG_OFF_REMOTE=remote:${OFFSITE_S3_BUCKET:-}/ota-backups"; } > "$cfg" ;;
      /*) mkdir -p "$OTA_OFFSITE_REMOTE"; mounts+=(-v "$OTA_OFFSITE_REMOTE:/offsite")
          echo "RCLONE_CONFIG_OFF_REMOTE=/offsite" > "$cfg" ;;
      *) note "OTA_OFFSITE_REMOTE must be s3 or an absolute folder" ;;
    esac
    { echo "RCLONE_CONFIG_OFF_TYPE=crypt"; echo "RCLONE_CONFIG_OFF_PASSWORD=$obscured"; } >> "$cfg"
    name=$(basename "$dir")
    if docker run --rm --user "$(id -u):$(id -g)" --env-file "$cfg" "${mounts[@]}" "$RCLONE_IMAGE" \
         copy /backup "off:$name" --quiet; then
      { docker run --rm --user "$(id -u):$(id -g)" --env-file "$cfg" "${mounts[@]}" "$RCLONE_IMAGE" \
          delete off: --min-age "${OTA_OFFSITE_KEEP_DAYS:-30}d" --quiet &&
        docker run --rm --user "$(id -u):$(id -g)" --env-file "$cfg" "${mounts[@]}" "$RCLONE_IMAGE" \
          rmdirs off: --leave-root --quiet; } || note "off-site prune failed"
    else
      note "off-site copy failed (the local backup is kept)"
    fi
    rm -f "$cfg"
  fi
fi
echo "$(pwd)/$dir"
exit $((warn * 2))
