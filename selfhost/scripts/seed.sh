#!/bin/sh
# Seeds a self-hosted Flagsmith (see selfhost/README.md) with the example
# experiment. Safe to run again: everything that exists is reused.
#
# Creates: organisation, project, environment, a Postgres warehouse connection
# (Flagsmith's own database), the multivariate flag event_delivery (control
# "stock", variant key "durable"), the metrics purchase and purchase_confirmed
# (occurrence; see example/README.md) and a running 50/50 experiment. Prints the client-side environment key.
#
# Credentials come from the environment, never from a file:
#   FLAGSMITH_API_URL          default http://localhost:8000
#   and one of:
#   FLAGSMITH_API_KEY_<host>   an organisation Master API key, named the way the
#                              Flagsmith CLI expects (localhost:8000 ->
#                              FLAGSMITH_API_KEY_localhost_8000)
#   FLAGSMITH_ADMIN_EMAIL and FLAGSMITH_ADMIN_PASSWORD
#                              a dashboard user. On an instance with no users yet,
#                              this user is created. A temporary Master API key is
#                              made for the run and revoked when it ends.
# Optional names: SEED_ORGANISATION (Experiments), SEED_PROJECT
# (flagsmith-experiments-rn), SEED_ENVIRONMENT (Development).
#
# Needs: curl, jq and the Flagsmith CLI v2 (brew install Flagsmith/tap/flagsmith).
set -eu

SKILL="$(cd "$(dirname "$0")/../../skills/flagsmith-experiment/scripts" && pwd)"
. "$SKILL/lib.sh"
need curl "Install curl."
need jq "Install jq: https://jqlang.org/download/"
need flagsmith "Install it: brew install Flagsmith/tap/flagsmith"

FLAGSMITH_API_URL=${FLAGSMITH_API_URL:-http://localhost:8000}
FLAGSMITH_API_URL=${FLAGSMITH_API_URL%/}
export FLAGSMITH_API_URL
ORG_NAME=${SEED_ORGANISATION:-Experiments}
PROJECT_NAME=${SEED_PROJECT:-flagsmith-experiments-rn}
ENV_NAME=${SEED_ENVIRONMENT:-Development}
host=$(printf '%s' "$FLAGSMITH_API_URL" | sed 's#^[a-zA-Z]*://##; s#/.*##; s#[^A-Za-z0-9]#_#g')
keyvar="FLAGSMITH_API_KEY_$host"

say() { printf '%s\n' "$*"; }

version=$(curl -sf "$FLAGSMITH_API_URL/version/") ||
  die "No Flagsmith at $FLAGSMITH_API_URL. Start it: cd selfhost && docker compose up -d"
[ "$(printf '%s' "$version" | jq -r .experimentation_enabled)" = true ] ||
  die "Experimentation is disabled on $FLAGSMITH_API_URL. Set EXPERIMENTATION_ENABLED=true"
say "Flagsmith $(printf '%s' "$version" | jq -r .image_tag) at $FLAGSMITH_API_URL"

json() { # json METHOD PATH [BODY]: Admin API call with the user token
  curl -sf -X "$1" "$FLAGSMITH_API_URL/$2" -H "Authorization: Token $token" \
    -H 'Content-Type: application/json' ${3:+--data "$3"}
}

if eval "[ -n \"\${$keyvar:-}\" ]"; then
  say "Using the Master API key in \$$keyvar"
  org_id=$(fs organisation list --jq "[.[] | select(.name == \"$ORG_NAME\")] + . | first | .id")
else
  : "${FLAGSMITH_ADMIN_EMAIL:?set FLAGSMITH_ADMIN_EMAIL and FLAGSMITH_ADMIN_PASSWORD, or $keyvar}"
  : "${FLAGSMITH_ADMIN_PASSWORD:?set FLAGSMITH_ADMIN_PASSWORD}"
  creds=$(jq -nc --arg e "$FLAGSMITH_ADMIN_EMAIL" --arg p "$FLAGSMITH_ADMIN_PASSWORD" '{email: $e, password: $p}')
  if [ "$(printf '%s' "$version" | jq -r '.self_hosted_data.has_users')" = false ]; then
    token=$(curl -sf -X POST "$FLAGSMITH_API_URL/api/v1/auth/users/" -H 'Content-Type: application/json' \
      --data "$(printf '%s' "$creds" | jq -c '. + {re_password: .password, first_name: "Admin", last_name: "User"}')" | jq -r .key) ||
      die "Could not create the first user"
    say "Created the first user $FLAGSMITH_ADMIN_EMAIL"
  else
    token=$(curl -sf -X POST "$FLAGSMITH_API_URL/api/v1/auth/login/" -H 'Content-Type: application/json' --data "$creds" | jq -r .key) ||
      die "Login failed for $FLAGSMITH_ADMIN_EMAIL"
  fi
  org_id=$(json GET api/v1/organisations/ | jq -r --arg n "$ORG_NAME" '.results[] | select(.name == $n) | .id' | head -1)
  if [ -z "$org_id" ]; then
    org_id=$(json POST api/v1/organisations/ "$(jq -nc --arg n "$ORG_NAME" '{name: $n}')" | jq -r .id) ||
      die "Could not create organisation $ORG_NAME"
    say "Created organisation $ORG_NAME ($org_id)"
  fi
  mk=$(json POST "api/v1/organisations/$org_id/master-api-keys/" \
    "$(jq -nc --arg n "seed-$(date +%s)" '{name: $n, is_admin: true}')") || die "Could not create a temporary Master API key"
  prefix=$(printf '%s' "$mk" | jq -r .prefix)
  export "$keyvar=$(printf '%s' "$mk" | jq -r .key)"
  trap 'json DELETE "api/v1/organisations/$org_id/master-api-keys/$prefix/" >/dev/null || say "WARN could not revoke temporary key $prefix"' EXIT
fi
[ -n "$org_id" ] || die "No organisation found"

project_id=$(fs project list --organisation "$org_id" --jq "[.[] | select(.name == \"$PROJECT_NAME\")] | first | .id // empty")
if [ -z "$project_id" ]; then
  project_id=$(fs project create "$PROJECT_NAME" --organisation "$org_id" --jq .id) || die "Could not create project $PROJECT_NAME"
  say "Created project $PROJECT_NAME ($project_id)"
else
  say "Project $PROJECT_NAME ($project_id) exists"
fi
export FLAGSMITH_PROJECT=$project_id

env_key=$(fs environment list --jq "[.[] | select(.name == \"$ENV_NAME\")] | first | .api_key // empty")
if [ -z "$env_key" ]; then
  env_key=$(fs environment create "$ENV_NAME" --jq .api_key) || die "Could not create environment $ENV_NAME"
  say "Created environment $ENV_NAME"
else
  say "Environment $ENV_NAME exists"
fi
export FLAGSMITH_ENVIRONMENT=$env_key

wh="api/v1/environments/$env_key/warehouse-connections/"
if [ -n "$(fs api "$wh" --jq '.[] | select(.warehouse_type == "postgres" and .config.source == "flagsmith_database") | .id')" ]; then
  say "Warehouse connection exists"
else
  printf '%s' '{"warehouse_type":"postgres","name":"Flagsmith database","config":{"source":"flagsmith_database"}}' |
    fs api "$wh" -X POST --input - >/dev/null || die "Could not create the warehouse connection"
  say "Created warehouse connection (Postgres, Flagsmith database)"
fi

# The experiment itself, through the Agent Skill's own script.
sh "$SKILL/apply.sh" --feature event_delivery --control stock --variant durable=durable \
  --event purchase --metric purchase --secondary-event purchase_confirmed \
  --aggregation occurrence --direction up --split 50 \
  --name "Durable event delivery" \
  --hypothesis "Persisting experiment events records more purchases than the in-memory SDK queue" \
  --start

say ""
say "Client-side environment key for $ENV_NAME:"
say "FLAGSMITH_ENVIRONMENT_KEY=$env_key"
