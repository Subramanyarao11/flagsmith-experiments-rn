#!/bin/sh
# Turns the agent's report into a decision the workflow can act on, and writes
# the issue comment. The agent can only hold a ship back, never cause one:
# shipping needs the agent's "ship", the same key on the scripts' RECOMMEND
# line, and no FAIL line anywhere. The ship job then asks a human to approve.
# Usage: gate.sh <dir>   (reads report.json and the *.txt outputs in <dir>)
# Prints winner=<key> (empty when nothing should ship) and writes <dir>/comment.md.
set -eu
dir=$1
report=$dir/report.json

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 2
}

jq -e '(.recommendation | IN("ship", "wait", "investigate")) and (.checks | type == "array") and (.next_steps | type == "array")' \
  "$report" >/dev/null 2>&1 || die "the agent's report is missing or does not match the schema"

script_rec=$(sed -n 's/^RECOMMEND \([A-Za-z0-9_-]*\).*/\1/p' "$dir/results.txt" | tail -1)
fails=$(cat "$dir/preflight.txt" "$dir/results.txt" "$dir/doctor.txt" | grep -cE '^(DELIVERY )?FAIL' || true)
agent_rec=$(jq -r .recommendation "$report")
agent_winner=$(jq -r '.winner // ""' "$report")

winner="" why=""
if [ "$agent_rec" != ship ]; then
  why="The agent recommends $agent_rec"
elif [ "$fails" -gt 0 ]; then
  why="The scripts report $fails FAIL line(s)"
elif [ -z "$script_rec" ] || [ "$script_rec" = wait ]; then
  why="The scripts recommend waiting"
elif [ "$agent_winner" != "$script_rec" ]; then
  why="The agent named \"$agent_winner\" but the scripts recommend \"$script_rec\""
elif ! printf '%s' "$script_rec" | grep -Eq '^[A-Za-z0-9_-]{1,64}$'; then
  why="The recommended key is not a plain variant key"
else
  winner=$script_rec
fi

# Keep agent text from pinging people or breaking out of the raw-output blocks.
clean() { sed -e 's/@/@\&#8203;/g' -e 's/```/` ` `/g'; }

{
  printf '### %s\n\n' "$(jq -r .headline "$report" | clean)"
  if [ -n "$winner" ]; then
    printf '**Decision: ship `%s`, waiting for approval.** The agent and the scripts agree and no check failed. The `ship` job of this run is paused on the `flagsmith-production` environment until a required reviewer approves it.\n\n' "$winner"
  else
    printf '**Decision: nothing to ship.** %s.\n\n' "$(printf '%s' "$why" | clean)"
  fi
  jq -r .summary "$report" | clean
  printf '\n\n| Check | Status | Detail |\n| --- | --- | --- |\n'
  jq -r '.checks[] | "| \(.name) | \(.status) | \(.detail | gsub("\\|"; "\\\\|") | gsub("\n"; " ")) |"' "$report" | clean
  if [ "$(jq '.next_steps | length' "$report")" -gt 0 ]; then
    printf '\n**Next steps**\n\n'
    jq -r '.next_steps[] | "- \(.)"' "$report" | clean
  fi
  for f in results doctor preflight; do
    printf '\n<details><summary>%s.sh output</summary>\n\n```text\n' "$f"
    sed 's/```/` ` `/g' "$dir/$f.txt"
    printf '```\n\n</details>\n'
  done
  printf '\n<sub>Written by Codex from the read-only output of the flagsmith-experiment skill. %s</sub>\n' "$(cat "$dir/context.txt" | tr '\n' ' ' | clean)"
} >"$dir/comment.md"

printf 'winner=%s\n' "$winner"
