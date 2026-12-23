#!/usr/bin/env bash
# Puts every test account, block and basket of a public sandbox back to the start.
set -euo pipefail
: "${APP_PREFIX:?Set APP_PREFIX.}" "${SIM_ADMIN_TOKEN:?Set SIM_ADMIN_TOKEN.}"
dashboard="${DASHBOARD_URL:-https://$APP_PREFIX-dashboard.fly.dev}"
store="${STORE_URL:-https://$APP_PREFIX-store.fly.dev}"

# curl reads the token from standard input, so it is not in the list of running programs.
post() {
  curl -fsS --retry 3 --retry-delay 5 -K - --json "$2" -o /dev/null "$1" \
    <<< "header = \"Authorization: Bearer $SIM_ADMIN_TOKEN\""
}
post "$dashboard/api/sim/reset" '{}'
post "$store/api/sim" '{"reset":true}'
curl -fsS "$dashboard/api/ledger/verify" | grep -q '"balanced":true'
echo 'Reset. The ledger balances.'
