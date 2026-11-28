#!/bin/sh
# Read-only summary of an experiment's results and a recommendation.
# Usage: results.sh <feature> [--refresh] [--threshold 0.95] [--truth <metric>]
#   --refresh      ask Flagsmith to recompute results first (about once per 5 minutes)
#   --threshold P  chance to beat control needed to call a winner (default 0.95)
#   --truth M      a secondary metric that records the primary action where
#                  events cannot get lost (server side); checks that every
#                  variant delivers the same share of its primary events
# Prints one line per variant of the primary metric (the experiment's first),
# one GUARDRAIL line per other metric and variant, then a RECOMMEND line:
# a variant key, control, or wait. A winner needs the threshold (default 95%),
# whatever the dashboard banner says (Flagsmith#9133). The sample ratio is
# checked here too, because srm_p_value is often null (Flagsmith#9128).
# With --truth, a DELIVERY line compares each variant's delivered share of
# events; a variant that loses more events makes a lift that is not real.
set -eu
. "$(dirname "$0")/lib.sh"

[ $# -ge 1 ] || die "usage: results.sh <feature> [--refresh] [--threshold 0.95] [--truth <metric>]"
feature=$1; shift
refresh=no threshold=0.95 truth=
while [ $# -gt 0 ]; do
  case "$1" in
    --refresh) refresh=yes ;;
    --threshold) threshold=$2; shift ;;
    --truth) [ $# -ge 2 ] || die "--truth needs a metric name"; truth=$2; shift ;;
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
  fs api "$EB/experiments/$xid/exposures/refresh/" -X POST >/dev/null || true
  fs api "$EB/experiments/$xid/results/refresh/" -X POST >/dev/null || printf 'WARN refresh refused (limit: about once per 5 minutes); showing the last results\n'
  i=0
  while [ $i -lt 20 ]; do
    pending=$( (fs api "$EB/experiments/$xid/results/" --jq '.results | (.as_of // "") < (.refresh_requested_at // "")'
      fs api "$EB/experiments/$xid/exposures/" --jq '.exposures | (.as_of // "") < (.refresh_requested_at // "")') | grep -c true) || pending=0
    [ "$pending" -gt 0 ] || break
    sleep 3
    i=$((i + 1))
  done
fi

r=$(fs api "$EB/experiments/$xid/results/" --jq '.results') || die "cannot read results for experiment $xid"
x=$(fs api "$EB/experiments/$xid/")
printf '%s' "$r" | jq -e '.payload.metrics[0]' >/dev/null 2>&1 || {
  printf 'RECOMMEND wait: no results computed yet for experiment %s; rerun with --refresh\n' "$xid"
  exit 0
}
expo=$(exposures_of "$xid") || expo=""
srmv="WARN exposures not computed"
if [ "$(printf '%s' "$x" | jq -r .status)" = completed ]; then
  srmv="WARN not checked once completed (shipping changes the split)"
elif [ -n "$expo" ]; then srmv=$(srm "$(split_of "$x")" "$expo" "$(printf '%s' "$r" | jq -r '.payload.srm_p_value // empty')")
fi
deliv=""
[ -z "$truth" ] || deliv=$(delivery "$r" "$x" "$truth")

jq -rn --argjson r "$r" --argjson x "$x" --argjson t "$threshold" --arg xid "$xid" --arg srm "$srmv" --arg deliv "$deliv" '
  def pct: if type == "number" then . * 1000 | round / 10 | tostring + "%" else "-" end;
  def spct: if type == "number" then (if . >= 0 then "+" else "" end) + (. | pct) else "-" end;
  # Inference entries without numbers (a variant with no control to compare) are left out.
  def usable: with_entries(select(.value.chance_to_win | type == "number"));
  $r.payload as $p | $x.metrics[0] as $meta
  | ([$p.metrics[] | select(.metric_id == $meta.metric)] | first // $p.metrics[0]) as $m0
  | ($m0 | .inference = ((.inference // {}) | usable)) as $m
  | (if $meta.aggregation == "occurrence" then "converted" else "mean" end) as $label
  | "EXPERIMENT \($xid) \"\($x.name)\" \($x.status), metric \($meta.metric_name) (\($meta.aggregation), expected to \($meta.expected_direction)), results as of \($r.as_of)\(if $x.status == "completed" and ($r.is_final | not) then " (NOT final: Flagsmith#9129, rerun with --refresh after the 5-minute limit)" elif $r.is_final then " (final)" else "" end), sample ratio \($srm | sub("^(PASS|WARN) "; ""))",
    ($m.variants | to_entries[] | .key as $k | .value as $v | ($m.inference[$k] // null) as $i
      | "VARIANT \($k) n=\($v.n) \($label)=\(if $v.n > 0 then ($v.sum / $v.n | if $label == "converted" then pct else (. * 1000 | round / 1000 | tostring) end) else "-" end)"
        + (if $i == null then (if $k == "control" then " (baseline)" else " (not compared: control has no results yet)" end)
           else " lift=\($i.lift | spct) CI[\($i.ci_low | spct), \($i.ci_high | spct)] chance_to_beat_control=\($i.chance_to_win | pct)" end)),
    ($x.metrics[1:][] as $g | ([$p.metrics[] | select(.metric_id == $g.metric)] | first) as $gm | select($gm != null)
      | ($gm.inference // {}) | usable | to_entries[]
      | "GUARDRAIL \($g.metric_name) (expected to \($g.expected_direction)) \(.key): lift=\(.value.lift | spct) CI[\(.value.ci_low | spct), \(.value.ci_high | spct)]"),
    (if $deliv != "" then "DELIVERY \($deliv)" else empty end),
    (if ($srm | startswith("FAIL")) then "RECOMMEND wait: sample ratio mismatch (\($srm | ltrimstr("FAIL "))); fix assignment before trusting results (run doctor.sh)"
     elif ($deliv | startswith("FAIL")) then "RECOMMEND wait: variants lose different shares of their events, so the lift reflects delivery, not behaviour; fix event delivery (run doctor.sh --app), then restart the experiment"
     elif (($m.inference // {}) | length) == 0 then "RECOMMEND wait: no per-variant results yet; send traffic, then rerun with --refresh"
     else ($m.inference | to_entries | max_by(.value.chance_to_win)) as $best
     | ([$m.variants[].n] | min) as $minn
     | if $best.value.chance_to_win >= $t then
         "RECOMMEND \($best.key): \($best.value.chance_to_win | pct) chance to beat control, lift \($best.value.lift | spct)" + (if $minn < 100 then " (small sample: smallest arm n=\($minn))" else "" end)
       elif ([$m.inference[].chance_to_win] | max) <= (1 - $t) then
         "RECOMMEND control: every variant has at most \((1 - $t) | pct) chance to beat control"
       else
         "RECOMMEND wait: best is \($best.key) at \($best.value.chance_to_win | pct), below the \($t | pct) threshold; keep collecting data (the dashboard banner may still name a winner: Flagsmith#9133)"
       end
     end)'
