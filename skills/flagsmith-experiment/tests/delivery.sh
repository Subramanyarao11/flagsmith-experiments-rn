#!/bin/sh
# Tests the delivery check (results.sh --truth) without a Flagsmith server.
# Usage: sh skills/flagsmith-experiment/tests/delivery.sh (from the repo root)
# The fixture is the 1,000-shopper simulation from the README: purchase is
# tracked by the SDK, purchase_confirmed by a direct request that is never lost.
# Prints one line per case and exits 1 if any case fails.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../scripts/lib.sh"
failed=0

x='{"status":"running","metrics":[
  {"metric":7,"metric_name":"purchase","aggregation":"occurrence","expected_direction":"increase"},
  {"metric":8,"metric_name":"purchase_confirmed","aggregation":"occurrence","expected_direction":"not_decrease"},
  {"metric":9,"metric_name":"revenue","aggregation":"sum","expected_direction":"increase"}]}'

# results <control purchases> <durable purchases> <control confirmed> <durable confirmed>
results() {
  printf '{"payload":{"metrics":[
    {"metric_id":7,"variants":{"control":{"n":451,"sum":%s},"durable":{"n":519,"sum":%s}}},
    {"metric_id":8,"variants":{"control":{"n":451,"sum":%s},"durable":{"n":519,"sum":%s}}}]}}' "$@"
}

# check <name> <expected line pattern> <results json> <truth metric>
check() {
  got=$(delivery "$3" "$x" "$4")
  if printf '%s\n' "$got" | grep -qE -- "$2"; then
    printf 'ok   %s\n' "$1"
  else
    printf 'FAIL %s: want /%s/, got: %s\n' "$1" "$2" "$got"
    failed=1
  fi
}

check simulation-1000 '^FAIL .*control 58\.7% \(158/269\), durable 92\.2% \(282/306\).*z=9\.4' "$(results 158 282 269 306)" purchase_confirmed
check equal-delivery '^PASS .*control 91\.8%.*durable 92\.2%' "$(results 247 282 269 306)" purchase_confirmed
check small-gap '^PASS' "$(results 240 282 269 306)" purchase_confirmed
check too-few '^WARN too few' "$(results 5 9 10 12)" purchase_confirmed
check not-a-metric '^WARN ground truth refund is not a metric' "$(results 158 282 269 306)" refund
check same-metric '^WARN .*is the primary metric itself' "$(results 158 282 269 306)" purchase
check not-occurrence '^WARN delivery check needs occurrence metrics' "$(results 158 282 269 306)" revenue

exit $failed
