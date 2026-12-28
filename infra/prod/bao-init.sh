#!/usr/bin/env bash
# First start of the production key safe (OpenBao). Run once, by the owner, at a terminal:
#   infra/prod/bao-init.sh
# 1. Initializes OpenBao with 3 unseal key shares (any 2 unseal it) and prints the shares and the
#    root token ONCE. They are never written to a file: store them offline before you confirm.
# 2. Unseals, mounts transit, writes two policies: ota-server (the API: create/read/sign app-*
#    keys only) and ota-backup (Raft snapshots only).
# 3. Creates a token for each (periodic, renewed by backup.sh) and writes them to the env file as
#    OTA_KEY_SAFE_TOKEN and OTA_BAO_BACKUP_TOKEN, without printing them.
# 4. Revokes the root token and restarts the API with its token.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
dc up -d --wait openbao >/dev/null </dev/null
state=$(bao_state)
[ "$state" = uninitialized ] || { echo "OpenBao is already initialized ($state). Nothing done." >&2; exit 1; }

json=$(dc exec -T openbao bao operator init -format=json -key-shares=3 -key-threshold=2 </dev/null)
field() { OTA_J=$json python3 -c 'import json,os,sys;d=json.loads(os.environ["OTA_J"]);v=d[sys.argv[1]];print("\n".join(v) if isinstance(v,list) else v)' "$1"; }
shares=$(field unseal_keys_b64)
root=$(field root_token)
unset json

cat <<'BANNER'

================================================================================
 OpenBao unseal key shares and root token. They are shown ONCE and stored nowhere.
 Store each share offline now (password manager, paper; ideally in different places).
 Any 2 of the 3 shares unseal OpenBao after every restart (infra/prod/unseal.sh).
 Lose 2 shares and every managed signing key is gone for good.
================================================================================
BANNER
i=0; while IFS= read -r s; do i=$((i+1)); echo " share $i: $s"; done <<<"$shares"
echo " root token (revoked at the end of this script; keep it only until then): $root"
echo
printf 'Type "stored" once the 3 shares are stored offline: '
IFS= read -r answer
[ "$answer" = stored ] || { echo "Not confirmed. OpenBao stays initialized and sealed; re-run is not possible: use the shares above with unseal.sh." >&2; exit 1; }
# Clear the shares from the visible screen where possible.
[ -t 1 ] && printf '\033[2J\033[3J\033[H'

n=0
while IFS= read -r s && [ $n -lt 2 ]; do n=$((n+1)); printf '%s\n' "$s" | bao_unseal_share >/dev/null; done <<<"$shares"
unset shares
[ "$(bao_state)" = ok ] || { echo "unseal failed" >&2; exit 1; }

printf '%s\n' "$root" | bao_as secrets enable transit >/dev/null
printf '%s\n' "$root" | bao_as auth tune -max-lease-ttl=8760h token/ >/dev/null
policy_server='path "transit/keys/app-*" { capabilities = ["create", "read", "update"] }
path "transit/sign/app-*" { capabilities = ["update"] }'
policy_backup='path "sys/storage/raft/snapshot" { capabilities = ["read"] }'
{ printf '%s\n' "$root"; printf '%s\n' "$policy_server"; } | dc exec -T openbao sh -c 'IFS= read -r BAO_TOKEN; export BAO_TOKEN; bao policy write ota-server -' >/dev/null
{ printf '%s\n' "$root"; printf '%s\n' "$policy_backup"; } | dc exec -T openbao sh -c 'IFS= read -r BAO_TOKEN; export BAO_TOKEN; bao policy write ota-backup -' >/dev/null
token_for() { printf '%s\n' "$root" | bao_as token create -orphan -period=8760h -policy="$1" -display-name="$1" -field=token; }
env_put OTA_KEY_SAFE_TOKEN "$(token_for ota-server)"
env_put OTA_BAO_BACKUP_TOKEN "$(token_for ota-backup)"
printf '%s\n' "$root" | bao_as token revoke -self >/dev/null
unset root
echo "✓ OpenBao initialized and unsealed; transit on; API and backup tokens written to $ENV_FILE; root token revoked"
set -a; . "$ENV_FILE"; set +a
dc up -d --wait server caddy >/dev/null </dev/null
echo "✓ API restarted with its key safe token: new apps get managed signing keys"
