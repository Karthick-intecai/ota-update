#!/usr/bin/env bash
# Unseals the production key safe after a restart (VM reboot, deploy, container restart).
# Asks for 2 of the 3 unseal key shares from infra/prod/bao-init.sh, without showing them.
# Usage: infra/prod/unseal.sh
set -euo pipefail
. "$(dirname "$0")/lib.sh"
state=$(bao_state)
case "$state" in
  ok) bao_renew_tokens || echo "! a key safe token did not renew" >&2
    echo "✓ OpenBao is already unsealed"; exit 0 ;;
  uninitialized) echo "OpenBao is not initialized: run infra/prod/bao-init.sh" >&2; exit 1 ;;
  down) echo "OpenBao is not running: run infra/prod/up.sh" >&2; exit 1 ;;
esac
for n in 1 2; do
  if [ -t 0 ]; then printf 'unseal share %s (hidden): ' "$n" >&2; IFS= read -rs share; echo >&2
  else IFS= read -r share; fi
  [ -n "$share" ] || { echo "empty share" >&2; exit 1; }
  printf '%s\n' "$share" | bao_unseal_share >/dev/null || true
  unset share
  [ "$(bao_state)" = ok ] && break
done
[ "$(bao_state)" = ok ] || { echo "✗ still sealed: wrong share?" >&2; exit 1; }
bao_renew_tokens || echo "! a key safe token did not renew" >&2
echo "✓ OpenBao unsealed: managed releases sign again"
