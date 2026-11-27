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
#                              FLAGSMITH_API_KEY_localhost_8000, my-host.com ->
#                              FLAGSMITH_API_KEY_my__host_com)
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
# The CLI reads a host-scoped key variable for any host but Flagsmith Cloud.
# Ask the CLI for its exact name (it names it when not logged in); otherwise
# apply its rule: "-" becomes "__", any other punctuation becomes "_".
keyvar=$(flagsmith auth status 2>&1 | grep -o 'FLAGSMITH_API_KEY_[A-Za-z0-9_]*' | head -n 1) || true
if [ -z "$keyvar" ]; then
  host=$(printf '%s' "$FLAGSMITH_API_URL" | sed 's#^[a-zA-Z]*://##; s#/.*##; s#-#__#g; s#[^A-Za-z0-9_]#_#g')
  keyvar="FLAGSMITH_API_KEY_$host"
fi

say() { printf '%s\n' "$*"; }

version=$(curl -sf "$FLAGSMITH_API_URL/version/") ||
  die "No Flagsmith at $FLAGSMITH_API_URL. Start it: cd selfhost && docker compose up -d"
[ "$(printf '%s' "$version" | jq -r .experimentation_enabled)" = true ] ||
  die "Experimentation is disabled on $FLAGSMITH_API_URL. Set EXPERIMENTATION_ENABLED=true"
say "Flagsmith $(printf '%s' "$version" | jq -r .image_tag) at $FLAGSMITH_API_URL"

# json METHOD PATH [BODY]: Admin API call. Prints the response body. On an
# HTTP error it prints Flagsmith's message to stderr and fails, so callers can
# stop instead of carrying on with an empty value.
json() {
  _out=$(curl -sS -X "$1" "$FLAGSMITH_API_URL/$2" -H 'Content-Type: application/json' \
    ${token:+-H "Authorization: Token $token"} ${3:+--data "$3"} -w '\n%{http_code}') ||
    { printf 'ERROR: could not reach %s\n' "$FLAGSMITH_API_URL" >&2; return 1; }
  _code=$(printf '%s' "$_out" | tail -n 1)
  _body=$(printf '%s' "$_out" | sed '$d')
  if [ "$_code" -ge 400 ]; then
    printf 'Flagsmith answered HTTP %s for %s %s: %s\n' "$_code" "$1" "$2" "$_body" >&2
    return 1
  fi
  printf '%s' "$_body"
}

# field JSON FILTER: prints a jq field, failing when it is empty or null.
field() {
  _v=$(printf '%s' "$1" | jq -r "$2 // empty") && [ -n "$_v" ] && printf '%s' "$_v"
}

token=

if eval "[ -n \"\${$keyvar:-}\" ]"; then
  say "Using the Master API key in \$$keyvar"
  org_id=$(fs organisation list --jq "[.[] | select(.name == \"$ORG_NAME\")] + . | first | .id")
else
  : "${FLAGSMITH_ADMIN_EMAIL:?set FLAGSMITH_ADMIN_EMAIL and FLAGSMITH_ADMIN_PASSWORD, or $keyvar}"
  : "${FLAGSMITH_ADMIN_PASSWORD:?set FLAGSMITH_ADMIN_PASSWORD}"
  creds=$(jq -nc --arg e "$FLAGSMITH_ADMIN_EMAIL" --arg p "$FLAGSMITH_ADMIN_PASSWORD" '{email: $e, password: $p}')
  if [ "$(printf '%s' "$version" | jq -r '.self_hosted_data.has_users')" = false ]; then
    r=$(json POST api/v1/auth/users/ \
      "$(printf '%s' "$creds" | jq -c '. + {re_password: .password, first_name: "Admin", last_name: "User"}')") ||
      die "Could not create the first user (see Flagsmith's message above; a password it rejects is the usual cause)"
    token=$(field "$r" .key) || die "Signing up returned no token"
    say "Created the first user $FLAGSMITH_ADMIN_EMAIL"
  else
    r=$(json POST api/v1/auth/login/ "$creds") || die "Login failed for $FLAGSMITH_ADMIN_EMAIL"
    token=$(field "$r" .key) || die "Login returned no token"
  fi
  r=$(json GET api/v1/organisations/) || die "Could not list organisations"
  org_id=$(printf '%s' "$r" | jq -r --arg n "$ORG_NAME" '.results[] | select(.name == $n) | .id' | head -1)
  if [ -z "$org_id" ]; then
    r=$(json POST api/v1/organisations/ "$(jq -nc --arg n "$ORG_NAME" '{name: $n}')") ||
      die "Could not create organisation $ORG_NAME"
    org_id=$(field "$r" .id) || die "Creating organisation $ORG_NAME returned no id"
    say "Created organisation $ORG_NAME ($org_id)"
  fi
  mk=$(json POST "api/v1/organisations/$org_id/master-api-keys/" \
    "$(jq -nc --arg n "seed-$(date +%s)" '{name: $n, is_admin: true}')") || die "Could not create a temporary Master API key"
  prefix=$(field "$mk" .prefix) || die "The temporary Master API key has no prefix"
  mkey=$(field "$mk" .key) || die "The temporary Master API key was not returned"
  export "$keyvar=$mkey"
  fs organisation list >/dev/null ||
    die "The Flagsmith CLI rejected the temporary key in \$$keyvar. Check: flagsmith auth status"
  trap 'json DELETE "api/v1/organisations/$org_id/master-api-keys/$prefix/" >/dev/null || say "WARN could not revoke temporary key $prefix"' EXIT
fi
[ -n "$org_id" ] || die "No organisation found"

project_id=$(fs project list --organisation "$org_id" --jq "[.[] | select(.name == \"$PROJECT_NAME\")] | first | .id // empty")
if [ -z "$project_id" ]; then
  # The CLI's stderr is shown only on failure, where it holds the reason; on
  # success it repeats "Created project". Self-hosted Flagsmith without a
  # licence allows one project per organisation.
  err=$(mktemp)
  if ! project_id=$(flagsmith project create "$PROJECT_NAME" --organisation "$org_id" --jq .id 2>"$err"); then
    cat "$err" >&2
    rm -f "$err"
    die "Could not create project $PROJECT_NAME (reason above). If the organisation already has a project, reuse it with SEED_PROJECT=<its name>, or use a new organisation with SEED_ORGANISATION=<new name>"
  fi
  rm -f "$err"
  say "Created project $PROJECT_NAME ($project_id)"
else
  say "Project $PROJECT_NAME ($project_id) exists"
fi
export FLAGSMITH_PROJECT="$project_id"

env_key=$(fs environment list --jq "[.[] | select(.name == \"$ENV_NAME\")] | first | .api_key // empty")
if [ -z "$env_key" ]; then
  env_key=$(fs environment create "$ENV_NAME" --jq .api_key) || die "Could not create environment $ENV_NAME"
  say "Created environment $ENV_NAME"
else
  say "Environment $ENV_NAME exists"
fi
export FLAGSMITH_ENVIRONMENT="$env_key"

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
