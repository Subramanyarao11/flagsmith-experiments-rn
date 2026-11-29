#!/bin/sh
# Read-only checks before setting up a Flagsmith experiment.
# Usage: preflight.sh
# Prints only WARN and FAIL lines, each with its fix, then one SUMMARY line
# with the resolved context. Exits 0 once the checks have run (the SUMMARY
# line carries the verdict) and 1 only when they could not run.
set -eu
. "$(dirname "$0")/lib.sh"

fails=0 warns=0 facts=""
fail() { line FAIL "$@"; fails=$((fails + 1)); }
warn() { line WARN "$@"; warns=$((warns + 1)); }
pass() { facts="$facts${facts:+, }$1"; }

need flagsmith "Install it: brew install Flagsmith/tap/flagsmith (or curl -fsSL https://get.flagsmith.com | sh)."
pass "cli $(flagsmith --version | sed 's/^flagsmith version //')"
need jq "Install jq: https://jqlang.org/download/"

if ! auth=$(flagsmith auth status --jq '"\(.kind) key for \(.apiUrl), orgs: \([.organisations[].name] | join(", "))"' 2>&1); then
  fail auth "$(printf '%s' "$auth" | grep -v '^Think this' | tr '\n' ' ')" \
    "export the API key variable named above (an organisation Master API key), or run: flagsmith login"
  exit 1
fi
pass "$auth"

ctx
prod=no
if is_production "$ENV_NAME"; then
  prod=yes
  warn production "environment \"$ENV_NAME\" looks like production" \
    "pick a non-production environment, or have the user confirm by typing the environment name"
fi

# Server version and experimentation support.
if ver=$(fs api version/ --jq '"\(.image_tag // .package_versions["."] // "unknown") \(.experimentation_enabled // "unknown") \(.is_saas // "unknown")"'); then
  set -- $ver
  tag=$1 exp=$2 saas=$3
else
  tag=unknown exp=unknown saas=unknown
fi
case "$API_URL" in *api.flagsmith.com*) saas=true ;; esac
if [ "$saas" = true ]; then
  pass "Flagsmith Cloud"
elif [ "$tag" = unknown ]; then
  warn version "could not read the server version" "check it is 2.263.0 or newer at $API_URL/version/"
elif [ "$(printf '%s\n2.263.0\n' "$tag" | sort -t. -k1,1n -k2,2n -k3,3n | head -1)" = 2.263.0 ]; then
  pass "Flagsmith $tag"
else
  fail version "$tag is older than 2.263.0; CLI writes and experiments need 2.263.0+" "upgrade the Flagsmith image"
fi
if [ "$exp" = false ]; then
  fail experimentation "disabled on this instance" "set EXPERIMENTATION_ENABLED=true on the API and task processor, then restart"
fi

# Warehouse connection: experiments need one that stores SDK events.
wh=$(fs api "$EB/warehouse-connections/" --jq '[.[] | select(.status == "connected")]
  | (map(select(.warehouse_type == "postgres" and .config.source == "flagsmith_database")) + map(select(.warehouse_type == "flagsmith")) + .)
  | first // empty | "\(.id) \(.warehouse_type) \(.config.source // "-") \(.total_events_received // 0)"') || wh=""
if [ -z "$wh" ]; then
  if [ "$saas" = true ]; then
    fix="connect a warehouse for this environment (Flagsmith type) in the dashboard"
  else
    fix="printf '%s' '{\"warehouse_type\":\"postgres\",\"name\":\"Flagsmith database\",\"config\":{\"source\":\"flagsmith_database\"}}' | flagsmith api $EB_SHOWN/warehouse-connections/ -X POST --input -"
  fi
  fail warehouse "no connected warehouse in $ENV_NAME, so SDK events are rejected" "$fix"
else
  set -- $wh
  if [ "$2" = postgres ] && [ "$3" = flagsmith_database ]; then
    pass "warehouse postgres (Flagsmith database), $4 events"
  elif [ "$2" = flagsmith ] && [ "$saas" != true ]; then
    fail warehouse "type flagsmith is Cloud-only; self-hosted answers events with 404" \
      "delete connection $1 and create {\"warehouse_type\":\"postgres\",\"config\":{\"source\":\"flagsmith_database\"}}"
  elif [ "$saas" = true ]; then
    pass "warehouse $2, $4 events"
  else
    warn warehouse "$2 connection: self-hosted Flagsmith stores SDK events only with postgres + flagsmith_database" \
      "make sure your pipeline loads events into this warehouse"
  fi
fi

printf 'SUMMARY %s fail, %s warn: %s; api=%s project=%s(%s) environment=%s(%s) production=%s\n' \
  "$fails" "$warns" "$facts" "$API_URL" "$PROJECT_NAME" "$PROJECT_ID" "$ENV_NAME" "$ENV_MASKED" "$prod"
