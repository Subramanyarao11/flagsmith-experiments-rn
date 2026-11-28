#!/bin/sh
# Tests gate.sh: the agent can hold a ship back but never cause one.
# Usage: sh .github/experiment-agent/test-gate.sh (from the repo root)
set -eu
gate=$(cd "$(dirname "$0")" && pwd)/gate.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
failed=0

# case <name> <expected winner> <agent recommendation> <agent winner|null> <RECOMMEND line> [extra results line]
case_() {
  name=$1 want=$2 rec=$3 win=$4 line=$5 extra=${6:-}
  d=$tmp/$name
  mkdir -p "$d"
  printf 'SUMMARY 0 fail, 0 warn\n' >"$d/preflight.txt"
  printf 'SUMMARY 0 fail, 0 warn, 11 pass\n' >"$d/doctor.txt"
  printf 'flag=f truth=t run=1\n' >"$d/context.txt"
  { printf 'VARIANT durable n=600\n'; [ -z "$extra" ] || printf '%s\n' "$extra"; printf '%s\n' "$line"; } >"$d/results.txt"
  jq -n --arg r "$rec" --argjson w "$win" '{recommendation: $r, winner: $w, headline: "h @team", summary: "s ```x```", checks: [{name: "a|b", status: "pass", detail: "d"}], next_steps: ["n"]}' >"$d/report.json"
  got=$(sh "$gate" "$d")
  if [ "$got" = "winner=$want" ] && [ -s "$d/comment.md" ]; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s: want winner=%s, got %s\n' "$name" "$want" "$got"
    failed=1
  fi
}

case_ agree-ship durable ship '"durable"' 'RECOMMEND durable: 97% chance to beat control'
case_ agent-waits '' wait null 'RECOMMEND durable: 97% chance to beat control'
case_ agent-other-key '' ship '"control"' 'RECOMMEND durable: 97% chance to beat control'
case_ scripts-wait '' ship '"durable"' 'RECOMMEND wait: best is durable at 80%'
case_ delivery-fail '' ship '"durable"' 'RECOMMEND durable: 97% chance to beat control' 'DELIVERY FAIL share ...'
case_ no-recommend '' ship '"durable"' 'EXPERIMENT 1'

# The comment never pings anyone or opens a raw block from agent text.
grep -q '@team' "$tmp/agree-ship/comment.md" && { echo 'FAIL mention not neutralised'; failed=1; }
grep -q 'Decision: ship `durable`' "$tmp/agree-ship/comment.md" || { echo 'FAIL ship decision missing'; failed=1; }

# A report that breaks the schema stops the run.
d=$tmp/bad && mkdir -p "$d" && cp "$tmp/agree-ship/"*.txt "$d/" && echo '{"recommendation":"yolo"}' >"$d/report.json"
if sh "$gate" "$d" >/dev/null 2>&1; then echo 'FAIL bad report accepted'; failed=1; else echo 'ok   bad-report'; fi

exit $failed
