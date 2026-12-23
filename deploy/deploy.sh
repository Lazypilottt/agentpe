#!/usr/bin/env bash
# Puts a public sandbox on Fly.io, or updates it. docs/hosting.md lists what to set up first.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

: "${FLY_ORG:?Set FLY_ORG to your Fly.io organization.}"
: "${APP_PREFIX:?Set APP_PREFIX. App names on Fly.io are shared by everyone, so pick your own.}"
: "${DATABASE_URL:?Set DATABASE_URL to the database, as jdbc:postgresql://host/name?sslmode=require}"
: "${DATABASE_USER:?Set DATABASE_USER.}" "${DATABASE_PASSWORD:?Set DATABASE_PASSWORD.}"
: "${SIM_ADMIN_TOKEN:?Set SIM_ADMIN_TOKEN to a long random value.}"
: "${WEBHOOK_SECRET:?Set WEBHOOK_SECRET to a long random value.}"
if [[ "$SIM_ADMIN_TOKEN" == sandbox-admin ]]; then
  echo 'SIM_ADMIN_TOKEN is the one from this repository, which everyone knows. Pick another.' >&2
  exit 1
fi

switch="http://$APP_PREFIX-switch.internal:8080"
dashboard="https://$APP_PREFIX-dashboard.fly.dev"
store="https://$APP_PREFIX-store.fly.dev"
mcp="$APP_PREFIX-mcp.fly.dev"
ap2="https://$APP_PREFIX-ap2.fly.dev"

# deploy <name> <Dockerfile> [NAME=value ...]. Secrets come on standard input, never as arguments.
deploy() {
  local app="$APP_PREFIX-$1" name="$1" dockerfile="$2" settings=() secrets apps
  shift 2
  for setting in "$@"; do settings+=(--env "$setting"); done
  secrets="$(cat)"
  apps="$(flyctl apps list --org "$FLY_ORG" --quiet)"
  grep -qx "$app" <<< "$apps" || flyctl apps create "$app" --org "$FLY_ORG"
  [[ -z "$secrets" ]] || flyctl secrets import --stage --app "$app" <<< "$secrets"
  # One machine each: the shop keeps its baskets in memory, and the switch owns the clock.
  flyctl deploy . --app "$app" --config "deploy/fly/$name.toml" --dockerfile "$dockerfile" \
    --remote-only --ha=false --yes "${settings[@]}"
}

deploy switch switch/Dockerfile \
  "DEMO_GROCER_WEBHOOK_URL=http://$APP_PREFIX-store.internal:3000/api/webhooks/agentpe" << SECRETS
DATABASE_URL='$DATABASE_URL'
DATABASE_USER='$DATABASE_USER'
DATABASE_PASSWORD='$DATABASE_PASSWORD'
SIM_ADMIN_TOKEN='$SIM_ADMIN_TOKEN'
DEMO_GROCER_WEBHOOK_SECRET='$WEBHOOK_SECRET'
SECRETS

deploy ap2 bridges/ap2/Dockerfile \
  "AGENTPE_SWITCH_URL=$switch" "BANK_APP_URL=$dashboard/bank" < /dev/null

deploy store store/Dockerfile \
  "AGENTPE_SWITCH_URL=$switch" "AP2_URL=http://$APP_PREFIX-ap2.internal:8110" \
  "STORE_URL=$store" "BANK_APP_URL=$dashboard/bank" << SECRETS
SIM_ADMIN_TOKEN='$SIM_ADMIN_TOKEN'
STORE_WEBHOOK_SECRET='$WEBHOOK_SECRET'
SECRETS

deploy mcp bridges/mcp/Dockerfile \
  "AGENTPE_SWITCH_URL=$switch" "ALLOWED_HOSTS=$mcp" < /dev/null

deploy dashboard dashboard/Dockerfile "SWITCH_URL=$switch" < /dev/null

for url in "$dashboard/api/ledger/verify" "$store/api/state" "https://$mcp/healthz" "$ap2/healthz"; do
  echo "Checking $url"
  curl -fsS --retry 10 --retry-delay 3 --retry-all-errors -o /dev/null "$url"
done
echo "The sandbox is up: $dashboard"
