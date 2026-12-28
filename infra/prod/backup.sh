#!/usr/bin/env bash
# Backs up the production stack: a pg_dump of the server database and a copy of the release-file
# bucket, into infra/prod/backups/<UTC time>/ with a manifest.json. Keeps the newest 7 backups.
# Prints the backup folder. Restore needs the same .env.prod (OTA_SECRET_KEY): keep a copy of it
# somewhere safe, separately from the backups.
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
level=$(dc exec -T postgres psql -U postgres -d ota_server -tAc \
  "select count(*) || ' migrations, last ' || max(created_at) from drizzle.__drizzle_migrations")
files=$(find "$dir/files" -type f | wc -l | tr -d ' ')
dump=$(wc -c < "$dir/db.dump" | tr -d ' ')
cat > "$dir/manifest.json" <<JSON
{ "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "project": "$PROJECT", "dumpBytes": $dump,
  "files": $files, "migrationLevel": "$level" }
JSON
# Prune: keep the newest $KEEP folders (names sort by time).
ls -1d backups/*/ | sort | awk -v k="$KEEP" '{a[NR]=$0} END {for (i = 1; i <= NR - k; i++) print a[i]}' |
  while IFS= read -r old; do rm -rf "$old"; done
echo "$(pwd)/$dir"
