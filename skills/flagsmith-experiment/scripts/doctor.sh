#!/bin/sh
# Read-only health check of a running Flagsmith experiment.
# Usage: doctor.sh <feature> [--refresh]
#   --refresh  ask Flagsmith to recompute exposures and results first
#              (allowed about once every 5 minutes; changes no configuration)
# Prints one line per check: PASS, WARN or FAIL with the fix. Exits 1 on FAIL.
set -eu
. "$(dirname "$0")/lib.sh"

[ $# -ge 1 ] || die "usage: doctor.sh <feature> [--refresh]"
feature=$1 refresh=no
[ "${2:-}" = --refresh ] && refresh=yes
ctx

fails=0
fail() { line FAIL "$@"; fails=$((fails + 1)); }

fid=$(fs feature get "$feature" --jq .id) || die "flag $feature not found in project $PROJECT_NAME"
ex=$(experiment_for "$fid")
[ -n "$ex" ] || die "no experiment on $feature in $ENV_NAME. Set one up first (scripts/apply.sh)"
xid=${ex%% *}
x=$(fs api "$EB/experiments/$xid/") || die "cannot read experiment $xid"

# 1. Status
status=$(printf '%s' "$x" | jq -r .status)
case "$status" in
  running) line PASS experiment "$xid \"$(printf '%s' "$x" | jq -r .name)\" is running" ;;
  created) fail experiment "$xid is created but not started, so nobody is enrolled" "flagsmith api $EB/experiments/$xid/start/ -X POST (after approval)" ;;
  *) line WARN experiment "$xid is $status; no new exposures are recorded" ;;
esac

# 2. Every variant in the split has a key
nokey=$(printf '%s' "$x" | jq -r '[.experiment_rollout.multivariate_feature_state_values[].multivariate_feature_option] as $in
  | [.feature.multivariate_options[] | select((.id as $i | $in | index($i)) and ((.key // "") == "")) | "\(.id)=\(.string_value // .integer_value // .boolean_value)"] | join(", ")')
if [ -n "$nokey" ]; then
  fail variant-keys "variants without a key: $nokey; Flagsmith then counts no exposures for any arm, and exposures sent meanwhile stay uncounted" \
    "add a key to each (references/api.md#variant-key); it applies immediately"
else
  line PASS variant-keys "$(printf '%s' "$x" | jq -r '[.feature.multivariate_options[].key // empty] | "control, " + join(", ")')"
fi

# 3. Events arriving
wh=$(fs api "$EB/warehouse-connections/" --jq '[.[] | select(.status == "connected")] | first // empty
  | "\(.id) \(.warehouse_type) \(.total_events_received // 0) \(.last_event_received_at // "never")"') || wh=""
names=""
if [ -z "$wh" ]; then
  fail events "no connected warehouse, so the events endpoint rejects SDK events" "run scripts/preflight.sh for the exact fix"
else
  set -- $wh
  if [ "$3" -gt 0 ]; then
    line PASS events "$3 received, last at $4"
  else
    fail events "none received yet" "init the SDK with enableEvents: true (and eventProcessorConfig.eventsApiUrl when self-hosted), identify() the user, then use the app"
  fi
  names=$(fs api "$EB/warehouse-connections/$1/events/" --jq '.events[]') || names=""
fi

# 4. Exposure events
if printf '%s\n' "$names" | grep -qx '\$flag_exposure'; then
  line PASS exposure-events "\$flag_exposure received in this environment"
else
  fail exposure-events "no \$flag_exposure events" "read the flag with flagsmith.getExperimentFlag('$feature') after identify(), not getValue/hasFeature"
fi

# 5. Metric event names match what arrives, exactly
for mid in $(printf '%s' "$x" | jq -r '.metrics[].metric'); do
  m=$(fs api "$EB/experiment-metrics/$mid/" --jq '"\(.name)\t\(.definition.event)"') || continue
  mname=$(printf '%s' "$m" | cut -f1) mev=$(printf '%s' "$m" | cut -f2)
  if printf '%s\n' "$names" | grep -qxF -- "$mev"; then
    line PASS "metric:$mname" "event \"$mev\" received"
  elif near=$(printf '%s\n' "$names" | grep -ixF -- "$mev" | head -1) && [ -n "$near" ]; then
    fail "metric:$mname" "metric counts \"$mev\" but the app sends \"$near\" (names are case-sensitive; unmatched events are dropped)" \
      "change the app to trackEvent('$mev'), or create a metric for \"$near\""
  else
    got=$(printf '%s\n' "$names" | grep -v '^\$' | head -5 | paste -sd, - || true)
    fail "metric:$mname" "no \"$mev\" events received (got: ${got:-none})" "call flagsmith.trackEvent('$mev') where the conversion happens (if you just sent some, rerun in a minute: the name list lags)"
  fi
done

# 6. Exposures per variant, 7. sample ratio
if [ "$refresh" = yes ]; then
  fs api "$EB/experiments/$xid/exposures/refresh/" -X POST >/dev/null || line WARN refresh "exposures refresh refused (limit: about once per 5 minutes)"
  fs api "$EB/experiments/$xid/results/refresh/" -X POST >/dev/null || line WARN refresh "results refresh refused (limit: about once per 5 minutes)"
  i=0
  while [ $i -lt 20 ]; do
    pending=$(fs api "$EB/experiments/$xid/exposures/" --jq '.exposures | (.as_of // "") < (.refresh_requested_at // "")') || pending=false
    [ "$pending" = true ] || break
    sleep 3
    i=$((i + 1))
  done
fi
expo=$(fs api "$EB/experiments/$xid/exposures/" --jq '.exposures.payload // empty | [.timeseries.points[].new_identities | to_entries[]]
  | group_by(.key) | map({key: .[0].key, value: (map(.value) | add)}) | from_entries') || expo=""
if [ -z "$expo" ]; then
  line WARN exposures "not computed yet" "rerun with --refresh"
else
  split=$(printf '%s' "$x" | jq -c '.feature.multivariate_options as $o | .experiment_rollout.multivariate_feature_state_values
    | map(. as $v | {key: ($o[] | select(.id == $v.multivariate_feature_option) | .key // "unkeyed-\(.id)"), value: .percentage_allocation})
    | from_entries | . + {control: (100 - (to_entries | map(.value) | add))}')
  zero=$(jq -rn --argjson s "$split" --argjson e "$expo" '[$s | keys[] | select(($e[.] // 0) == 0)] | join(", ")')
  counts=$(jq -rn --argjson s "$split" --argjson e "$expo" '[$s | keys[] | "\(.)=\($e[.] // 0)"] | join(" ")')
  if [ -n "$zero" ]; then
    fail exposures "$counts; no exposures for: $zero" "check that users in every variant reach the getExperimentFlag call"
  else
    line PASS exposures "$counts"
  fi
  srm=$(fs api "$EB/experiments/$xid/results/" --jq '.results.payload.srm_p_value // empty') || srm=""
  # Without a server p-value: chi-square against the configured split, p < 0.001.
  verdict=$(jq -rn --argjson s "$split" --argjson e "$expo" --arg p "$srm" '
    ($s | keys) as $k | ([$k[] | $e[.] // 0] | add) as $n
    | if $n < 100 then "WARN too few exposures to judge (n=\($n))"
      elif $p != "" then (if ($p | tonumber) < 0.001 then "FAIL p=\($p)" else "PASS p=\($p)" end)
      else ([$k[] | (($e[.] // 0) - $n * $s[.] / 100) as $d | $d * $d / ($n * $s[.] / 100)] | add) as $chi
        | ([10.83, 13.82, 16.27, 18.47, 20.52][($k | length) - 2] // 20.52) as $crit
        | if $chi > $crit then "FAIL chi2=\($chi * 100 | round / 100)" else "PASS chi2=\($chi * 100 | round / 100)" end
      end')
  case "$verdict" in
    FAIL*) fail sample-ratio "${verdict#FAIL } vs the configured split: assignment or exposure logging is biased" \
      "make sure every variant calls getExperimentFlag the same way and nothing filters users per variant" ;;
    PASS*) line PASS sample-ratio "${verdict#PASS } (split $(printf '%s' "$split" | jq -r 'to_entries | map("\(.key) \(.value)%") | join(", ")'))" ;;
    *) line WARN sample-ratio "${verdict#WARN }" ;;
  esac
fi

[ "$fails" -eq 0 ] || exit 1
