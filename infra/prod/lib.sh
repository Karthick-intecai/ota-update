# Shared by the stack scripts: loads the env file and defines `dc` (docker compose for the stack).
# OTA_ENV_FILE picks another env file (the restore test uses a throwaway one); default .env.prod.
cd "$(dirname "${BASH_SOURCE[0]}")"
ENV_FILE=${OTA_ENV_FILE:-.env.prod}
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE: run infra/prod/setup.sh" >&2; exit 1; }
set -a; . "$ENV_FILE"; set +a
PROJECT=${OTA_PROJECT:-ota-prod}
# Optional services: Mailpit while email goes to it (local), the tunnel when it has a token (VM).
profiles=()
case "${SMTP_URL:-smtp://mail:1025}" in smtp://mail:*) profiles+=(local-mail) ;; esac
[ -z "${TUNNEL_TOKEN:-}" ] || profiles+=(tunnel)
COMPOSE_PROFILES=$(IFS=,; echo "${profiles[*]:-}")
export COMPOSE_PROFILES
dc() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f compose.yml "$@"; }
RCLONE_IMAGE=rclone/rclone:1.71.2
# rclone on the stack network, talking to the stack's SeaweedFS as remote "s3:".
rclone_s3() {
  docker run --rm --network "${PROJECT}_default" --user "$(id -u):$(id -g)" \
    -e RCLONE_CONFIG_S3_TYPE=s3 -e RCLONE_CONFIG_S3_PROVIDER=SeaweedFS \
    -e RCLONE_CONFIG_S3_ENDPOINT=http://s3:8333 -e RCLONE_CONFIG_S3_REGION=us-east-1 \
    -e RCLONE_CONFIG_S3_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" \
    -e RCLONE_CONFIG_S3_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
    "$@"
}

# env_put KEY VALUE: set KEY in the env file (replacing it). The value travels in the environment,
# never on a command line.
env_put() {
  local key=$1 tmp; tmp=$(mktemp)
  if grep -qE "^$key=" "$ENV_FILE"; then
    OTA_V=$2 awk -v k="$key" -F= '$1==k{print k"="ENVIRON["OTA_V"]; next}{print}' "$ENV_FILE" > "$tmp"
  else
    { cat "$ENV_FILE"; OTA_V=$2 awk -v k="$key" 'BEGIN{print k"="ENVIRON["OTA_V"]}'; } > "$tmp"
  fi
  chmod 600 "$tmp" && mv "$tmp" "$ENV_FILE"
}

# OpenBao state from inside its container (no token): ok | sealed | uninitialized | down.
bao_state() {
  local code
  code=$(dc exec -T openbao sh -c 'wget -S -qO- http://127.0.0.1:8200/v1/sys/health 2>&1 >/dev/null | awk "/HTTP\\//{print \$2; exit}"' 2>/dev/null </dev/null) || code=
  case "$code" in 200|429) echo ok ;; 503) echo sealed ;; 501) echo uninitialized ;; *) echo down ;; esac
}

# bao_unseal_share: reads one unseal share on stdin and submits it; prints "sealed true|false".
bao_unseal_share() {
  dc exec -T openbao sh -c 'IFS= read -r k; printf "{\"key\":\"%s\"}" "$k" | wget -qO- --header "Content-Type: application/json" --post-file=/dev/stdin http://127.0.0.1:8200/v1/sys/unseal' |
    grep -o '"sealed":[a-z]*' | tr ':' ' ' | tr -d '"'
}

# bao_renew_tokens: renews the API and backup tokens (periodic, 8760h). Run whenever the safe is
# open (unseal, up, nightly backup), so a VM that is off or sealed at 03:00 still renews them.
# Returns 1 if a token did not renew; prints nothing.
bao_renew_tokens() {
  local t rc=0
  for t in "${OTA_BAO_BACKUP_TOKEN:-}" "${OTA_KEY_SAFE_TOKEN:-}"; do
    [ -z "$t" ] || printf '%s\n' "$t" | bao_as token renew >/dev/null 2>&1 || rc=1
  done
  return $rc
}

# bao_as: runs `bao <args>` in the OpenBao container with the token read from this function's
# stdin (first line), so it is never on a command line or in the container's environment config.
bao_as() {
  dc exec -T openbao sh -c 'IFS= read -r BAO_TOKEN; export BAO_TOKEN; exec bao "$@"' bao "$@"
}
