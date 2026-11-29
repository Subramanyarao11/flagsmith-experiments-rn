#!/bin/sh
# Ends a Flagsmith experiment and rolls out the winner.
# Usage: ship.sh <feature> --winner <variant key|control> [--dry-run] [--confirm-production NAME]
#
# 1. Sets the experiment's rollout to 100% of identities on the winner. The
#    experiment's split lives in a system segment override that cannot be
#    edited or deleted directly, and it keeps serving after the experiment
#    completes (even after it is deleted), so this is the step that ships.
# 2. Completes the experiment, then makes its results final: completing alone
#    leaves the last running snapshot with is_final false (Flagsmith#9129).
# 3. Prints the one command for the human to run that points the environment
#    default (anonymous users, identities outside the experiment) at the winner.
#    The CLI asks them to confirm it; this script never passes --yes.
set -eu
. "$(dirname "$0")/lib.sh"

[ $# -ge 1 ] || die "usage: ship.sh <feature> --winner <key|control> [--dry-run] [--confirm-production NAME]"
feature=$1; shift
winner="" dry=no confirm=""
while [ $# -gt 0 ]; do
  case "$1" in
    --winner) winner=$2; shift ;;
    --dry-run) dry=yes ;;
    --confirm-production) confirm=$2; shift ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
[ -n "$winner" ] || die "--winner <variant key|control> is required"
ctx
if is_production "$ENV_NAME" && [ "$dry" = no ] && [ "$confirm" != "$ENV_NAME" ]; then
  die "\"$ENV_NAME\" looks like production. Ask the user to confirm, then pass --confirm-production \"$ENV_NAME\""
fi

fid=$(fs feature get "$feature" --jq .id) || die "flag $feature not found in project $PROJECT_NAME"
ex=$(experiment_for "$fid")
[ -n "$ex" ] || die "no experiment on $feature in $ENV_NAME"
xid=${ex%% *} status=${ex#* }
case "$status" in
  running | paused) ;;
  *) die "experiment $xid is $status; only a running or paused experiment can be shipped" ;;
esac
x=$(fs api "$EB/experiments/$xid/")

body=$(printf '%s' "$x" | jq -c --arg w "$winner" '
  .feature.multivariate_options as $o | .experiment_rollout
  | {enabled: true, rollout_percentage: 100, feature_state_value,
     multivariate_feature_state_values: [.multivariate_feature_state_values[]
       | . as $v | {multivariate_feature_option, percentage_allocation:
           (if ($o[] | select(.id == $v.multivariate_feature_option) | .key) == $w then 100 else 0 end)}]}')
if [ "$winner" != control ]; then
  printf '%s' "$x" | jq -e --arg w "$winner" '[.feature.multivariate_options[].key] | index($w)' >/dev/null ||
    die "no variant with key $winner; keys: control, $(printf '%s' "$x" | jq -r '[.feature.multivariate_options[].key // empty] | join(", ")')"
fi
value=$(printf '%s' "$x" | jq -r --arg w "$winner" 'if $w == "control" then .experiment_rollout.feature_state_value.value
  else (.feature.multivariate_options[] | select(.key == $w) | (.string_value // .integer_value // .boolean_value | tostring)) end')

if [ "$dry" = yes ]; then
  printf 'Ship plan for %s / %s, experiment %s (%s):\n' "$PROJECT_NAME" "$ENV_NAME" "$xid" "$status"
  is_production "$ENV_NAME" && printf 'WARN   %s looks like production\n' "$ENV_NAME"
  printf 'PLAN   set experiment rollout to 100%% of identities on %s (value "%s")\n' "$winner" "$value"
  printf 'PLAN   complete experiment %s and refresh its results to final (it cannot be restarted)\n' "$xid"
else
  printf '%s' "$body" | fs api "$EB/experiments/$xid/rollout/" -X PATCH --input - >/dev/null || die "setting the rollout failed"
  printf 'DONE   experiment rollout: 100%% of identities on %s (value "%s")\n' "$winner" "$value"
  fs api "$EB/experiments/$xid/complete/" -X POST >/dev/null || die "completing experiment $xid failed; the winner is already served to enrolled users"
  printf 'DONE   completed experiment %s\n' "$xid"
  # Final results need one more refresh, which the 5-minute limit may refuse.
  out=$(flagsmith api "$EB/experiments/$xid/results/refresh/" -X POST 2>&1) || out="refused $out"
  i=0
  while [ $i -lt 20 ] && [ "$(fs api "$EB/experiments/$xid/results/" --jq .results.is_final)" != true ]; do
    case "$out" in refused*) break ;; esac
    sleep 3
    i=$((i + 1))
  done
  if [ "$(fs api "$EB/experiments/$xid/results/" --jq .results.is_final)" = true ]; then
    printf 'DONE   results are final\n'
  else
    wait=$(printf '%s' "$out" | sed -n 's/.*available in \([0-9]*\) seconds.*/\1/p')
    printf 'WARN   results are not final yet (Flagsmith#9129): run results.sh %s --refresh%s\n' "$feature" "${wait:+ in ${wait}s}"
  fi
fi

# Environment default: what anonymous users and identities outside the
# experiment get. Weights only apply to identities, so set the value too.
cur=$(fs flag get "$feature" --jq '"\(.enabled)|\(.value)|" + ([.variants[] | "\(.key)=\(.weight)"] | join(","))')
zero=$(printf '%s' "$x" | jq -r '[.feature.multivariate_options[] | select(.key) | "\(.key)=0"] | join(",")')
if [ "$cur" = "true|$value|$zero" ]; then
  printf 'OK     environment default already serves "%s" to everyone else\n' "$value"
else
  printf 'HUMAN  for everyone outside the experiment, run this yourself (the CLI asks you to confirm):\n'
  printf '       flagsmith flag update %s -e %s --enable --value "%s" --weight %s\n' "$feature" "$ENV_SHOWN" "$value" "$zero"
fi
printf 'NEXT   once the app no longer needs the flag, remove it from the code, then archive it: flagsmith feature update %s --archive\n' "$feature"
