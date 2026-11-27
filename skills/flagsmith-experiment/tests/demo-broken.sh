#!/bin/sh
# Sets up a deliberately broken experiment on a LOCAL Flagsmith, for doctor.sh
# to diagnose (a demo, not a test of Flagsmith). Refuses any host but
# localhost, 127.0.0.1 or [::1], and environments that look like production.
#
# Usage: demo-broken.sh [--undo] [--feature NAME] [--app DIR]
#   --feature NAME  flag to use (default demo_checkout)
#   --app DIR       where to write the small demo app (default
#                   $TMPDIR/flagsmith-demo-app); it is outside your project
#   --undo          repair the three faults (the experiment stays running)
#
# Faults it sets up, each idempotent:
#   variant-key  the "Buy now" variant loses its key
#   event-name   the demo app sends trackEvent('Purchase'); the metric counts "purchase"
#   warehouse    the environment's warehouse connections are DELETED, so SDK
#                events are rejected (--undo creates the Postgres one again)
#
# Credentials and context come from the environment, as for the other scripts:
# FLAGSMITH_API_URL, FLAGSMITH_API_KEY_<host>, FLAGSMITH_PROJECT,
# FLAGSMITH_ENVIRONMENT. Prints one line per fault and the doctor command.
set -eu
. "$(dirname "$0")/../scripts/lib.sh"
scripts=$(cd "$(dirname "$0")/../scripts" && pwd)

undo=no feature=demo_checkout app="${TMPDIR:-/tmp}"
app="${app%/}/flagsmith-demo-app"
while [ $# -gt 0 ]; do
  case "$1" in
    --undo) undo=yes ;;
    --feature) [ $# -ge 2 ] || die "--feature needs a name"; feature=$2; shift ;;
    --app) [ $# -ge 2 ] || die "--app needs a folder"; app=$2; shift ;;
    *) die "usage: demo-broken.sh [--undo] [--feature NAME] [--app DIR]" ;;
  esac
  shift
done

# Refuse anything that is not this machine, before any API call.
need flagsmith "Install it: brew install Flagsmith/tap/flagsmith"
need jq "Install jq: https://jqlang.org/download/"
url=$(flagsmith config --json 2>/dev/null | jq -r '.apiUrl.value // empty') || url=""
host=$(printf '%s' "$url" | sed -E 's#^[a-zA-Z]+://##; s#/.*##; s#:[0-9]+$##')
case "$host" in
  localhost | 127.0.0.1 | '[::1]') ;;
  *) die "refusing to run against ${url:-an unknown host}: this demo breaks things, so it only runs on localhost" ;;
esac
ctx
! is_production "$ENV_NAME" || die "refusing to break environment \"$ENV_NAME\": it looks like production"

say() { printf '%-6s %s\n' "$1" "$2"; }
control="Add to cart" value="Buy now" key=buy_now

# The experiment: create it once with apply.sh, keyed and running.
fid=$(fs feature get "$feature" --jq .id) || fid=""
if [ -z "$fid" ] || [ -z "$(experiment_for "$fid")" ]; then
  [ "$undo" = no ] || die "no experiment on $feature yet; run without --undo first"
  sh "$scripts/apply.sh" --feature "$feature" --control "$control" --variant "$key=$value" \
    --event purchase --hypothesis "Demo: 'Buy now' raises purchases" --start | grep '^RESULT' || true
  fid=$(fs feature get "$feature" --jq .id)
fi

# variant-key: PUT the whole option back with key null (Flagsmith rejects "") or restored.
oid=$(fs feature get "$feature" --json | jq -r --arg v "$value" '.variants[] | select(.value == $v) | .id' | head -1)
[ -n "$oid" ] || die "$feature has no \"$value\" variant"
opt="api/v1/projects/$PROJECT_ID/features/$fid/mv-options/$oid/"
want=null; [ "$undo" = no ] || want="\"$key\""
fs api "$opt" | jq --argjson k "$want" '.key = $k' | fs api "$opt" -X PUT --input - >/dev/null ||
  die "could not update variant $oid"
if [ "$undo" = no ]; then
  say BROKE "variant-key: variant \"$value\" (option $oid) has no key"
else
  say FIXED "variant-key: variant \"$value\" has key $key again"
fi

# event-name: the demo app's purchase event.
ev=Purchase; [ "$undo" = no ] || ev=purchase
mkdir -p "$app/src"
printf '%s\n' '{ "name": "flagsmith-demo-app", "private": true, "dependencies": { "expo": "~58.0.26", "react-native": "0.88.1", "@flagsmith/react-native": "12.6.0", "@subramanyarao11/flagsmith-experiments-rn": "*" } }' >"$app/package.json"
cat >"$app/src/flagsmith.ts" <<EOF
import AsyncStorage from '@react-native-async-storage/async-storage';
import flagsmith from '@flagsmith/react-native';
import { createDurableEvents } from '@subramanyarao11/flagsmith-experiments-rn';

const durable = createDurableEvents({ storage: AsyncStorage });

export async function boot(userId: string) {
  await flagsmith.init({
    environmentID: process.env.EXPO_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY!,
    identity: userId, // the signed-in user's ID
    enableEvents: true,
    fetch: durable.fetch,
  });
  durable.attach(flagsmith);
}

export const buttonLabel = () =>
  flagsmith.getExperimentFlag('$feature')?.value ?? '$control';

export const onPurchase = () => flagsmith.trackEvent('$ev');
EOF
if [ "$undo" = no ]; then
  say BROKE "event-name: $app/src/flagsmith.ts sends trackEvent('Purchase'), the metric counts \"purchase\""
else
  say FIXED "event-name: $app/src/flagsmith.ts sends trackEvent('purchase')"
fi

# warehouse: delete every connection, or create the Postgres one again.
wh="$EB/warehouse-connections/"
if [ "$undo" = no ]; then
  for id in $(fs api "$wh" --jq '.[].id'); do
    fs api "$wh$id/" -X DELETE >/dev/null || die "could not delete warehouse connection $id"
  done
  say BROKE "warehouse: no warehouse connection in $ENV_NAME, so SDK events are rejected"
else
  if [ -z "$(fs api "$wh" --jq '.[] | select(.status == "connected") | .id')" ]; then
    printf '%s' '{"warehouse_type":"postgres","name":"Flagsmith database","config":{"source":"flagsmith_database"}}' |
      fs api "$wh" -X POST --input - >/dev/null || die "could not create the warehouse connection"
  fi
  say FIXED "warehouse: Postgres (Flagsmith database) connected in $ENV_NAME"
fi

say NEXT "sh $scripts/doctor.sh $feature --app $app"
