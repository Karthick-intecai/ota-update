#!/usr/bin/env bash
# Exits 0 only when every long-running OTA infra service reports "healthy".
# Exit 1: some service missing/unhealthy. Exit 2: Docker daemon not running.
set -uo pipefail
cd "$(dirname "$0")"

if ! docker info >/dev/null 2>&1; then
  echo "Docker daemon not running — start Docker Desktop" >&2
  exit 2
fi

SERVICES=(postgres valkey s3 clickhouse mail openbao)
failed=()
for svc in "${SERVICES[@]}"; do
  cid=$(docker compose ps -q "$svc" 2>/dev/null)
  if [ -z "$cid" ]; then
    failed+=("$svc (not running)")
    continue
  fi
  health=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$cid")
  if [ "$health" = "healthy" ]; then
    echo "✓ $svc healthy"
  else
    failed+=("$svc ($health)")
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  printf '✗ %s\n' "${failed[@]}" >&2
  exit 1
fi
echo "All ${#SERVICES[@]} services healthy"
