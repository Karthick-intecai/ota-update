#!/usr/bin/env bash
# Builds the Caddy image and validates its config. Usage: infra/prod/caddy-check.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
docker build -q -f infra/prod/caddy/Dockerfile -t ota-caddy:local . >/dev/null
docker run --rm -e OTA_DOMAIN=ota.localhost ota-caddy:local caddy validate --config /etc/caddy/Caddyfile
docker run --rm --entrypoint sh ota-caddy:local -c 'test -f /srv/docs/index.html && test -f /srv/docs/cli.html && test -f /srv/docs/expo.html && grep -q "expo-channel-name" /srv/docs/expo.html && ! grep -q "## Checks" /srv/docs/expo.html'
echo "✓ caddy image builds, config valid, docs pages present"
