#!/bin/sh
# Read-only summary of an experiment's results and a recommendation.
# Usage: results.sh <feature> [--refresh] [--threshold 0.95]
#   --refresh      ask Flagsmith to recompute results first (about once per 5 minutes)
#   --threshold P  chance to beat control needed to call a winner (default 0.95)
# Prints one line per variant of the primary metric (the experiment's first),
# one GUARDRAIL line per other metric and variant, then a RECOMMEND line:
# a variant key, control, or wait.
set -eu
. "$(dirname "$0")/lib.sh"

[ $# -ge 1 ] || die "usage: results.sh <feature> [--refresh] [--threshold 0.95]"
feature=$1; shift
refresh=no threshold=0.95
while [ $# -gt 0 ]; do
  case "$1" in
    --refresh) refresh=yes ;;
    --threshold) threshold=$2; shift ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
ctx

fid=$(fs feature get "$feature" --jq .id) || die "flag $feature not found in project $PROJECT_NAME"
ex=$(experiment_for "$fid")
[ -n "$ex" ] || die "no experiment on $feature in $ENV_NAME"
xid=${ex%% *}

if [ "$refresh" = yes ]; then
  fs api "$EB/experiments/$xid/results/refresh/" -X POST >/dev/null || printf 'WARN refresh refused (limit: about once per 5 minutes); showing the last results\n'
  i=0
  while [ $i -lt 20 ]; do
    pending=$(fs api "$EB/experiments/$xid/results/" --jq '.results | (.as_of // "") < (.refresh_requested_at // "")') || pending=false
    [ "$pending" = true ] || break
    sleep 3
    i=$((i + 1))
  done
fi

r=$(fs api "$EB/experiments/$xid/results/" --jq '.results') || die "cannot read results for experiment $xid"
x=$(fs api "$EB/experiments/$xid/" --jq '{name, status, metrics}')
printf '%s' "$r" | jq -e '.payload.metrics[0]' >/dev/null 2>&1 || {
  printf 'RECOMMEND wait: no results computed yet for experiment %s; rerun with --refresh\n' "$xid"
  exit 0
}

jq -rn --argjson r "$r" --argjson x "$x" --argjson t "$threshold" --arg xid "$xid" '
  def pct: . * 1000 | round / 10 | tostring + "%";
  def spct: (if . >= 0 then "+" else "" end) + (. | pct);
  $r.payload as $p | $x.metrics[0] as $meta
  | ([$p.metrics[] | select(.metric_id == $meta.metric)] | first // $p.metrics[0]) as $m
  | (if $meta.aggregation == "occurrence" then "converted" else "mean" end) as $label
  | "EXPERIMENT \($xid) \"\($x.name)\" \($x.status), metric \($meta.metric_name) (\($meta.aggregation), expected to \($meta.expected_direction)), results as of \($r.as_of)",
    ($m.variants | to_entries[] | .key as $k | .value as $v | ($m.inference[$k] // null) as $i
      | "VARIANT \($k) n=\($v.n) \($label)=\(if $v.n > 0 then ($v.sum / $v.n | if $label == "converted" then pct else (. * 1000 | round / 1000 | tostring) end) else "-" end)"
        + (if $i == null then " (baseline)"
           else " lift=\($i.lift | spct) CI[\($i.ci_low | spct), \($i.ci_high | spct)] chance_to_beat_control=\($i.chance_to_win | pct)" end)),
    ($x.metrics[1:][] as $g | ([$p.metrics[] | select(.metric_id == $g.metric)] | first) as $gm | select($gm != null)
      | $gm.inference | to_entries[]
      | "GUARDRAIL \($g.metric_name) (expected to \($g.expected_direction)) \(.key): lift=\(.value.lift | spct) CI[\(.value.ci_low | spct), \(.value.ci_high | spct)]"),
    (if ($p.srm_p_value // 1) < 0.001 then "RECOMMEND wait: sample ratio mismatch (p=\($p.srm_p_value)); fix assignment before trusting results (run doctor.sh)"
     else ($m.inference | to_entries | max_by(.value.chance_to_win)) as $best
     | ([$m.variants[].n] | min) as $minn
     | if $best.value.chance_to_win >= $t then
         "RECOMMEND \($best.key): \($best.value.chance_to_win | pct) chance to beat control, lift \($best.value.lift | spct)" + (if $minn < 100 then " (small sample: smallest arm n=\($minn))" else "" end)
       elif ([$m.inference[].chance_to_win] | max) <= (1 - $t) then
         "RECOMMEND control: every variant has at most \((1 - $t) | pct) chance to beat control"
       else
         "RECOMMEND wait: best is \($best.key) at \($best.value.chance_to_win | pct), below the \($t | pct) threshold; keep collecting data"
       end
     end)'
