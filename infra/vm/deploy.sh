#!/usr/bin/env bash
# Deploys a git ref to the VM: fetch, check out, rebuild and restart the stack, smoke-check it.
#   infra/vm/deploy.sh <branch | tag | commit>     (e.g. infra/vm/deploy.sh main)
# Reads OTA_VM_HOST, OTA_VM_USER, OTA_VM_PORT from ~/.config/ota/vm.env; uses ~/.ssh/ota_vm_ed25519.
# The ref must already be on GitHub (origin). After a deploy the key safe stays unsealed unless
# OpenBao was recreated; the script says so if it needs infra/prod/unseal.sh.
set -euo pipefail
ref=${1:?usage: deploy.sh <git ref>}
conf=${OTA_VM_CONF:-$HOME/.config/ota/vm.env}
[ -f "$conf" ] || { echo "missing $conf (OTA_VM_HOST=, OTA_VM_USER=, OTA_VM_PORT=)" >&2; exit 1; }
. "$conf"
: "${OTA_VM_HOST:?}" "${OTA_VM_USER:?}"
git fetch -q origin
if git rev-parse --verify -q "origin/$ref" >/dev/null || git rev-parse --verify -q "refs/tags/$ref" >/dev/null; then
  :
elif git cat-file -e "$ref^{commit}" 2>/dev/null && git branch -r --contains "$ref" 2>/dev/null | grep -q 'origin/'; then
  :
else
  echo "$ref is not on origin: push it first" >&2; exit 1
fi
ssh -i "$HOME/.ssh/ota_vm_ed25519" -p "${OTA_VM_PORT:-22}" -o IdentitiesOnly=yes "$OTA_VM_USER@$OTA_VM_HOST" \
  "set -euo pipefail; cd /opt/ota && git fetch -q --prune origin && git checkout -q --detach \$(git rev-parse --verify -q origin/$ref || echo $ref) &&
   echo \"deploying \$(git log --oneline -1)\" && infra/prod/up.sh && infra/prod/smoke.sh"
