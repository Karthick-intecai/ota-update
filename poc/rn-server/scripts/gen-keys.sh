#!/usr/bin/env bash
# Generates the POC 2 Ed25519 signing key. private-key.pem is git-ignored; only the public key is committed.
set -euo pipefail
cd "$(dirname "$0")/../keys"
[ -f private-key.pem ] && { echo "private-key.pem exists; refusing to overwrite" >&2; exit 1; }
openssl genpkey -algorithm ed25519 -out private-key.pem
chmod 600 private-key.pem
openssl pkey -in private-key.pem -pubout -out public-key.pem
# Raw 32-byte public key, base64, for the app config (OTA_PUBLIC_KEY).
openssl pkey -in private-key.pem -pubout -outform DER | tail -c 32 | base64 > public-key.raw.b64
echo "public key (raw b64): $(cat public-key.raw.b64)"
