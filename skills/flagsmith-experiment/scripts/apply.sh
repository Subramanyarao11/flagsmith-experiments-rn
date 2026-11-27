#!/bin/sh
# Plans or creates a Flagsmith experiment: multivariate flag with keyed
# variants, metric, experiment, and optionally starts it. Idempotent: what
# already exists and matches is reused, conflicts stop the run.
#
# Usage:
#   apply.sh --feature checkout_button --control blue --variant green=green \
#     --event purchase --hypothesis "Green raises purchases" [options] --dry-run
#   (same arguments without --dry-run, after the user approves the plan)
#
# Options:
#   --feature NAME          flag name (required)
#   --control VALUE         value control users get (required for a new flag)
#   --variant KEY=VALUE     a variant; repeat for more (key "control" is reserved)
#   --type T                value type: string (default), integer or boolean
#   --event NAME            exact, case-sensitive event name the app sends (required)
#   --metric NAME           metric name (default: the event name)
#   --aggregation A         occurrence (default), count, sum or mean
#   --direction D           up (default), down or informational
#   --hypothesis TEXT       required
#   --name TEXT             experiment name (default: "<feature> experiment")
#   --split PCT             percent of enrolled users per variant (default: equal split)
#   --rollout PCT           percent of identities enrolled (default: 100)
#   --start                 start the experiment after creating it
#   --dry-run               print the plan, change nothing
#   --confirm-production N  required to write to an environment that looks
#                           like production; N must equal its name
set -eu
. "$(dirname "$0")/lib.sh"

feature="" control="" variants="" vtype=string event="" metric="" agg=occurrence
direction=up hypothesis="" name="" split="" rollout=100 start=no dry=no confirm=""
while [ $# -gt 0 ]; do
  case "$1" in
    --feature) feature=$2; shift ;;
    --control) control=$2; shift ;;
    --variant) variants="$variants$2
"; shift ;;
    --type) vtype=$2; shift ;;
    --event) event=$2; shift ;;
    --metric) metric=$2; shift ;;
    --aggregation) agg=$2; shift ;;
    --direction) direction=$2; shift ;;
    --hypothesis) hypothesis=$2; shift ;;
    --name) name=$2; shift ;;
    --split) split=$2; shift ;;
    --rollout) rollout=$2; shift ;;
    --start) start=yes ;;
    --dry-run) dry=yes ;;
    --confirm-production) confirm=$2; shift ;;
    *) die "unknown option $1 (see the header of $0)" ;;
  esac
  shift
done
IFS='
' # variant values may contain spaces; $variants is newline-separated
[ -n "$feature" ] || die "--feature is required"
[ -n "$variants" ] || die "at least one --variant KEY=VALUE is required"
[ -n "$event" ] || die "--event is required"
[ -n "$hypothesis" ] || die "--hypothesis is required"
[ -n "$metric" ] || metric=$event
[ -n "$name" ] || name="$feature experiment"
case "$vtype" in string | integer | boolean) ;; *) die "--type must be string, integer or boolean" ;; esac
case "$agg" in occurrence | count | sum | mean) ;; *) die "--aggregation must be occurrence, count, sum or mean" ;; esac
case "$direction" in up) expected=increase ;; down) expected=decrease ;; informational) expected=not_decrease ;; *) die "--direction must be up, down or informational" ;; esac

nvar=0
for kv in $variants; do
  k=${kv%%=*}
  [ "$k" != "$kv" ] && [ -n "$k" ] || die "--variant must be KEY=VALUE, got: $kv"
  [ "$k" != control ] || die "\"control\" is a reserved key; control users get --control"
  nvar=$((nvar + 1))
done
[ -n "$split" ] || split=$(awk -v n="$nvar" 'BEGIN { printf "%g", int(10000 / (n + 1)) / 100 }')
awk -v s="$split" -v n="$nvar" 'BEGIN { exit !(s > 0 && s * n < 100) }' || die "--split $split x $nvar variants leaves no users for control"

ctx
if is_production "$ENV_NAME" && [ "$dry" = no ] && [ "$confirm" != "$ENV_NAME" ]; then
  die "\"$ENV_NAME\" looks like production. Ask the user to confirm, then pass --confirm-production \"$ENV_NAME\""
fi

do_() { # do_ <description> <command...>: prints the step, runs it unless dry-run
  _d=$1; shift
  if [ "$dry" = yes ]; then
    printf 'PLAN   %s\n' "$_d"
  else
    if ! _out=$("$@" 2>&1 >/dev/null); then
      die "$_d failed: $(printf '%s' "$_out" | grep -v '^Think this' | head -3)"
    fi
    printf 'DONE   %s\n' "$_d"
  fi
}
[ "$dry" = yes ] && printf 'Plan for %s / %s (%s):\n' "$PROJECT_NAME" "$ENV_NAME" "$ENV_KEY"
is_production "$ENV_NAME" && printf 'WARN   %s looks like production\n' "$ENV_NAME"

# 1. Flag
if fj=$(fs feature get "$feature" --json); then
  cur=$(printf '%s' "$fj" | jq -r '.default_value // ""')
  printf 'EXISTS flag %s (id %s, default value "%s")\n' "$feature" "$(printf '%s' "$fj" | jq -r .id)" "$cur"
  if [ -n "$control" ] && [ "$cur" != "$control" ]; then
    printf 'WARN   flag default is "%s", not "%s"; control users get "%s"\n' "$cur" "$control" "$cur"
  fi
  control=$cur
else
  [ -n "$control" ] || die "flag $feature does not exist; pass --control VALUE"
  do_ "create flag $feature with default value \"$control\" (control), off in every environment; the experiment turns it on for enrolled users" \
    flagsmith feature create "$feature" --value "$control"
  fj='{"variants":[]}'
fi

# 2. Variants, each with a key so exposures can be attributed
for kv in $variants; do
  k=${kv%%=*} v=${kv#*=}
  ek=$(printf '%s' "$fj" | jq -r --arg k "$k" '.variants[] | select(.key == $k) | .value' | head -1)
  if [ -n "$ek" ]; then
    [ "$ek" = "$v" ] || die "variant key $k exists with value \"$ek\", not \"$v\""
    printf 'EXISTS variant %s = "%s"\n' "$k" "$v"
    continue
  fi
  nk=$(printf '%s' "$fj" | jq -r --arg v "$v" '.variants[] | select(.value == $v and (.key // "") == "") | .id' | head -1)
  [ -z "$nk" ] || die "variant \"$v\" (id $nk) has no key, so its exposures cannot be attributed. Add a key: see references/api.md#variant-key"
  do_ "add variant $k = \"$v\" (weight 0 outside the experiment)" \
    flagsmith feature variant add "$feature" --value "$v" --key "$k" --weight 0 --type "$vtype"
done

# 3. Metric
mj=$(fs api "$EB/experiment-metrics/?page_size=100" --jq "[.results[] | select(.name == \"$metric\")] | first // empty") || mj=""
if [ -n "$mj" ]; then
  me=$(printf '%s' "$mj" | jq -r '.definition.event')
  [ "$me" = "$event" ] || die "metric \"$metric\" already exists and counts event \"$me\", not \"$event\". Pick another --metric name"
  metric_id=$(printf '%s' "$mj" | jq -r .id)
  printf 'EXISTS metric %s (id %s) counting event "%s"\n' "$metric" "$metric_id" "$event"
else
  body=$(jq -nc --arg n "$metric" --arg e "$event" --arg a "$agg" --arg d "$direction" \
    '{name: $n, aggregation: $a, direction: $d, definition: {version: 1, event: $e}}')
  do_ "create metric $metric: $agg of event \"$event\" (case-sensitive), direction $direction" \
    sh -c 'printf "%s" "$1" | flagsmith api "$2" -X POST --input -' _ "$body" "$EB/experiment-metrics/"
  metric_id=$(fs api "$EB/experiment-metrics/?page_size=100" --jq "[.results[] | select(.name == \"$metric\")] | first | .id // empty") || metric_id=""
fi

# 4. Experiment
fid=$(fs feature get "$feature" --jq .id) || fid=""
ex=""
[ -z "$fid" ] || ex=$(experiment_for "$fid")
if [ -n "$ex" ] && [ "${ex#* }" != completed ]; then
  xid=${ex%% *} xstatus=${ex#* }
  printf 'EXISTS experiment %s (%s) on %s\n' "$xid" "$xstatus" "$feature"
else
  alloc=""
  for kv in $variants; do alloc="$alloc ${kv%%=*}=$split%"; done
  ctrl=$(awk -v s="$split" -v n="$nvar" 'BEGIN { printf "%g", 100 - s * n }')
  if [ "$dry" = yes ]; then
    printf 'PLAN   create experiment "%s": %s%% of identities, control=%s%%%s, metric %s expected to %s\n' \
      "$name" "$rollout" "$ctrl" "$alloc" "$metric" "$expected"
    xid="" xstatus=created
  else
    mvs=$(fs feature get "$feature" --json | jq -c --arg s "$split" --arg keys "$(for kv in $variants; do printf '%s\n' "${kv%%=*}"; done)" \
      '[.variants[] | select(.key as $k | $keys | split("\n") | index($k)) | {multivariate_feature_option: .id, percentage_allocation: ($s | tonumber)}]')
    body=$(jq -nc --argjson f "$fid" --arg n "$name" --arg h "$hypothesis" --arg m "$metric_id" --arg x "$expected" \
      --argjson r "$rollout" --arg t "$vtype" --arg c "$control" --argjson mv "$mvs" \
      '{feature: $f, name: $n, hypothesis: $h, metrics: [{metric: $m, expected_direction: $x}],
        experiment_rollout: {enabled: true, rollout_percentage: $r,
          feature_state_value: {type: $t, value: $c}, multivariate_feature_state_values: $mv}}')
    xid=$(printf '%s' "$body" | flagsmith api "$EB/experiments/" -X POST --input - --jq .id 2>&1) ||
      die "create experiment failed: $(printf '%s' "$xid" | head -2)"
    xstatus=created
    printf 'DONE   create experiment "%s" (id %s): %s%% of identities, control=%s%%%s\n' "$name" "$xid" "$rollout" "$ctrl" "$alloc"
  fi
fi

# 5. Start
if [ "$start" = yes ] && [ "$xstatus" = created ]; then
  if [ "$dry" = yes ]; then
    printf 'PLAN   start the experiment. From then on its split is a system segment override that can only change through the experiment (references/api.md#lock)\n'
  else
    fs api "$EB/experiments/$xid/start/" -X POST --jq .status >/dev/null || die "start failed"
    printf 'DONE   start experiment %s (split is now locked to the experiment)\n' "$xid"
    xstatus=running
  fi
elif [ "$start" = no ] && [ "$xstatus" = created ] && [ "$dry" = yes ]; then
  printf 'NOTE   not starting (pass --start to start it)\n'
fi

if [ "$dry" = no ]; then
  printf 'RESULT experiment=%s status=%s feature=%s metric_event=%s environment=%s\n' "$xid" "$xstatus" "$feature" "$event" "$ENV_KEY"
fi
