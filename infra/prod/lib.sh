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
