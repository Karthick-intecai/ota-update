#!/usr/bin/env bash
# Deploys a git ref to the VM: fetch, check out, rebuild and restart the stack, smoke-check it.
#   infra/vm/deploy.sh <branch | tag | commit>     (e.g. infra/vm/deploy.sh main)
# Reads OTA_VM_HOST, OTA_VM_USER, OTA_VM_PORT (and optionally OTA_VM_KEY, an SSH key file) from
# ~/.config/ota/vm.env. The commit is sent to the VM as a git bundle over SSH, so it doesn't have to
# be pushed to GitHub first. After a deploy the key safe stays unsealed unless
# OpenBao was recreated; the script says so if it needs infra/prod/unseal.sh.
set -euo pipefail
ref=${1:?usage: deploy.sh <git ref>}
conf=${OTA_VM_CONF:-$HOME/.config/ota/vm.env}
[ -f "$conf" ] || { echo "missing $conf (OTA_VM_HOST=, OTA_VM_USER=, OTA_VM_PORT=)" >&2; exit 1; }
. "$conf"
: "${OTA_VM_HOST:?}" "${OTA_VM_USER:?}"
sha=$(git rev-parse --verify -q "$ref^{commit}") || { echo "unknown git ref: $ref" >&2; exit 1; }
SSH=(ssh -p "${OTA_VM_PORT:-22}" -o BatchMode=yes)
[ -z "${OTA_VM_KEY:-}" ] || SSH+=(-i "$OTA_VM_KEY" -o IdentitiesOnly=yes)
SSH+=("$OTA_VM_USER@$OTA_VM_HOST")
bundle=$(mktemp "${TMPDIR:-/tmp}/ota-deploy.XXXXXX"); trap 'rm -f "$bundle"' EXIT
git bundle create -q "$bundle" "$sha" 2>/dev/null || git bundle create -q "$bundle" HEAD
"${SSH[@]}" 'cat > /tmp/ota-deploy.bundle' < "$bundle"
"${SSH[@]}" "set -euo pipefail; cd /opt/ota && git fetch -q /tmp/ota-deploy.bundle '+$sha:refs/deploy/current' 2>/dev/null || git fetch -q /tmp/ota-deploy.bundle; rm -f /tmp/ota-deploy.bundle
  git checkout -q --detach $sha && echo \"deploying \$(git log --oneline -1)\" && infra/prod/up.sh && infra/prod/smoke.sh"
