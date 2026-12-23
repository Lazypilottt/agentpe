#!/usr/bin/env bash
# Starts the sandbox. In a codespace every port has its own web address, so the shop has to know the bank app's.
set -euo pipefail
if [ -n "${CODESPACE_NAME:-}" ]; then
  export BANK_APP_URL="https://$CODESPACE_NAME-5173.$GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN/bank"
fi
docker compose up --detach --wait
