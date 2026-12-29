#!/usr/bin/env bash
# Builds and starts the production stack, waits until every service is healthy, prints the URLs.
# Safe to re-run: secrets are kept, db-init only applies new migrations.
# Usage: infra/prod/up.sh [extra docker compose up args]
set -euo pipefail
cd "$(dirname "$0")"
[ -n "${OTA_ENV_FILE:-}" ] || bash setup.sh
. ./lib.sh
# Settings the server would refuse at startup, checked before anything restarts (a running stack
# keeps serving instead of crash-looping on a typo).
bad=
case "${MAIL_FROM:-}" in ''|*@*) ;; *) bad="MAIL_FROM needs an email address (setup.sh --set MAIL_FROM)" ;; esac
case "${SMTP_URL:-}" in *[[:space:]]*) bad="SMTP_URL contains spaces (setup.sh --set SMTP_URL)" ;; esac
[ -z "$bad" ] || { echo "✗ $bad: nothing restarted" >&2; exit 1; }
dc build
dc up -d --wait --remove-orphans "$@"
P=${OTA_PUBLIC_SCHEME}://; S=${OTA_PUBLIC_PORT_SUFFIX}
cat <<URLS
✓ $PROJECT is up
  dashboard  ${P}app.${OTA_DOMAIN}${S}
  api        ${P}api.${OTA_DOMAIN}${S}
  docs       ${P}docs.${OTA_DOMAIN}${S}
URLS
case ",$COMPOSE_PROFILES," in *,local-mail,*) echo "  mail       http://127.0.0.1:${OTA_MAIL_UI_PORT:-8026}" ;; esac
case ",$COMPOSE_PROFILES," in *,tunnel,*) echo "  tunnel     on (Cloudflare serves https for the names above)" ;; esac
case "$(bao_state)" in
  uninitialized) echo "  key safe   not initialized: run infra/prod/bao-init.sh (once)" ;;
  sealed) echo "  key safe   SEALED: run infra/prod/unseal.sh (managed releases fail until then)" ;;
  ok) bao_renew_tokens && echo "  key safe   unsealed" || echo "  key safe   unsealed, but a token did not renew" ;;
  *) echo "  key safe   not answering: docker compose logs openbao" ;;
esac
