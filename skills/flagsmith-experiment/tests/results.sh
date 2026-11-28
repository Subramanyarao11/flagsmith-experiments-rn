#!/bin/sh
# Tests results.sh end to end against a stub Flagsmith CLI (no server).
# Usage: sh skills/flagsmith-experiment/tests/results.sh (from the repo root)
# Prints one line per case and exits 1 if any case fails.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
results="$here/../scripts/results.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
failed=0

# The stub answers the calls results.sh makes from JSON files in $FIXTURE,
# applying --jq like the real CLI.
mkdir "$tmp/bin"
cat >"$tmp/bin/flagsmith" <<'EOF'
#!/bin/sh
f=$FIXTURE q=. path=""
prev=""
for a in "$@"; do
  [ "$prev" = --jq ] && q=$a
  prev=$a
done
case "$1 $2" in
  "config --json") json='{"apiUrl":{"value":"http://stub"},"project":{"value":"1"},"environment":{"value":"envkey"}}' ;;
  "project get") json='{"id":1,"name":"shop"}' ;;
  "environment get") json='{"name":"Live"}' ;;
  "feature get") json='{"id":5}' ;;
  api\ *)
    path=$2
    case "$path" in
      */experiments/\?*) json=$(cat "$f/list.json") ;;
      */results/) json=$(cat "$f/results.json") ;;
      */exposures/) json='{"exposures":{"payload":null}}' ;;
      */experiments/*/) json=$(cat "$f/experiment.json") ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
printf '%s' "$json" | jq -r "$q"
EOF
chmod +x "$tmp/bin/flagsmith"

# fixture <name> <results payload metrics json>
fixture() {
  d=$tmp/$1
  mkdir -p "$d"
  printf '{"results":[{"id":1,"status":"running","feature":{"id":5}}]}' >"$d/list.json"
  printf '{"id":1,"name":"Durable event delivery","status":"running","metrics":[
    {"metric":7,"metric_name":"purchase","aggregation":"occurrence","expected_direction":"increase"},
    {"metric":8,"metric_name":"purchase_confirmed","aggregation":"occurrence","expected_direction":"not_decrease"}],
    "feature":{"multivariate_options":[{"id":1,"key":"durable"}]},
    "experiment_rollout":{"multivariate_feature_state_values":[{"multivariate_feature_option":1,"percentage_allocation":50}]}}' >"$d/experiment.json"
  printf '{"results":{"as_of":"2026-11-28T12:00:00Z","is_final":false,"payload":{"srm_p_value":null,"metrics":%s}}}' "$2" >"$d/results.json"
}

# check <name> <pattern that must match> <pattern that must not match|-> [results.sh args]
check() {
  name=$1 want=$2 not=$3; shift 3
  out=$(PATH="$tmp/bin:$PATH" FIXTURE="$tmp/$name" sh "$results" event_delivery "$@" 2>&1) || true
  if printf '%s\n' "$out" | grep -qE -- "$want" && { [ "$not" = - ] || ! printf '%s\n' "$out" | grep -qE -- "$not"; }; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s: want /%s/, not /%s/, got:\n%s\n' "$name" "$want" "$not" "$out"
    failed=1
  fi
}

# The live shop's first agent run: only the durable variant has results.
fixture one-variant '[{"metric_id":7,"variants":{"durable":{"n":2,"sum":0}},"inference":{"durable":{"lift":null,"ci_low":null,"ci_high":null,"chance_to_win":null}}},
  {"metric_id":8,"variants":{"durable":{"n":2,"sum":0}},"inference":{"durable":{"lift":null,"chance_to_win":null}}}]'
check one-variant '^RECOMMEND wait: no per-variant results yet' 'jq: error|RECOMMEND control' --truth purchase_confirmed
check one-variant 'VARIANT durable n=2 converted=0% \(not compared: control has no results yet\)' 'baseline'

fixture winner '[{"metric_id":7,"variants":{"control":{"n":500,"sum":100},"durable":{"n":500,"sum":140}},"inference":{"durable":{"lift":0.4,"ci_low":0.1,"ci_high":0.7,"chance_to_win":0.99}}},
  {"metric_id":8,"variants":{"control":{"n":500,"sum":110},"durable":{"n":500,"sum":150}},"inference":{"durable":{"lift":0.36,"ci_low":0.1,"ci_high":0.6,"chance_to_win":0.99}}}]'
check winner '^RECOMMEND durable: 99% chance' 'jq: error'
check winner '^DELIVERY PASS' 'jq: error' --truth purchase_confirmed

exit $failed
