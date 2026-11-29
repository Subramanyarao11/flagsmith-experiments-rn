# shellcheck shell=sh
# Shared helpers for the flagsmith-experiment scripts. Source it; do not run it.
# Credentials and context come from the Flagsmith CLI: FLAGSMITH_API_URL, the
# API key variable the CLI asks for, FLAGSMITH_PROJECT / FLAGSMITH_ENVIRONMENT
# or flagsmith.json. Nothing here stores or prints a secret.

export FLAGSMITH_NO_INPUT=1

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 2
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"
}

# fs <args>: the Flagsmith CLI, never interactive, with stderr (success
# chatter and errors) dropped. Callers check the exit status.
fs() {
  flagsmith "$@" 2>/dev/null
}

# ctx: resolves PROJECT_ID, PROJECT_NAME, ENV_KEY, ENV_NAME, API_URL, EB (the
# environment-scoped Admin API path), and for printed output ENV_SHOWN and
# EB_SHOWN (see below) and ENV_MASKED. Dies with a fix when something is unset.
ctx() {
  need flagsmith "Install it: brew install Flagsmith/tap/flagsmith (or curl -fsSL https://get.flagsmith.com | sh)."
  need jq "Install jq: https://jqlang.org/download/"
  _c=$(flagsmith config --json 2>/dev/null) || die "flagsmith config failed. Run: flagsmith config"
  API_URL=$(printf '%s' "$_c" | jq -r '.apiUrl.value')
  _p=$(printf '%s' "$_c" | jq -r '.project.value // empty')
  ENV_KEY=$(printf '%s' "$_c" | jq -r '.environment.value // empty')
  [ -n "$_p" ] || die "No project selected. Set FLAGSMITH_PROJECT=<id or name>, pass -p, or run: flagsmith init"
  [ -n "$ENV_KEY" ] || die "No environment selected. Set FLAGSMITH_ENVIRONMENT=<client-side key> (see: flagsmith environment list)"
  if ! _pj=$(flagsmith project get "$_p" --jq '{id,name}' 2>&1); then
    die "Cannot read project $_p: $(printf '%s' "$_pj" | head -1)"
  fi
  PROJECT_ID=$(printf '%s' "$_pj" | jq -r .id)
  PROJECT_NAME=$(printf '%s' "$_pj" | jq -r .name)
  ENV_NAME=$(fs environment get "$ENV_KEY" --jq .name) || die "Environment $ENV_KEY not found in project $PROJECT_NAME. See: flagsmith environment list"
  EB="api/v1/environments/$ENV_KEY"
  # Printed commands name the environment by its variable when that holds the
  # key, so they run as printed and the key stays off the screen; a key from
  # the CLI's config file is printed as is. Summaries show only a prefix.
  if [ "${FLAGSMITH_ENVIRONMENT:-}" = "$ENV_KEY" ]; then
    ENV_SHOWN='$FLAGSMITH_ENVIRONMENT'
  else
    ENV_SHOWN=$ENV_KEY
  fi
  EB_SHOWN="api/v1/environments/$ENV_SHOWN"
  ENV_MASKED="$(printf '%s' "$ENV_KEY" | cut -c1-4)…"
}

# is_production <environment name>: true for names that look like production.
is_production() {
  printf '%s' "$1" | grep -Eiq '(^|[^a-z])(prod|production|live|prd)([^a-z]|$)'
}

# experiment_for <feature id>: newest experiment for the feature that is not
# completed, else the newest completed one. Prints "id status" or nothing.
experiment_for() {
  fs api "$EB/experiments/?page_size=100" --jq "[.results[] | select(.feature.id == $1)]
    | (map(select(.status != \"completed\")) + map(select(.status == \"completed\")))
    | first // empty | \"\(.id) \(.status)\""
}

line() {
  # line <PASS|WARN|FAIL> <check> <detail> [fix]
  if [ -n "${4:-}" ]; then
    printf '%s %s: %s -> fix: %s\n' "$1" "$2" "$3" "$4"
  else
    printf '%s %s: %s\n' "$1" "$2" "$3"
  fi
}

# split_of <experiment json>: {"control": pct, "<key>": pct, ...} of the rollout.
split_of() {
  printf '%s' "$1" | jq -c '.feature.multivariate_options as $o | .experiment_rollout.multivariate_feature_state_values
    | map(. as $v | {key: ($o[] | select(.id == $v.multivariate_feature_option) | .key // "unkeyed-\(.id)"), value: .percentage_allocation})
    | from_entries | . + {control: (100 - (to_entries | map(.value) | add // 0))}'
}

# exposures_of <experiment id>: {"<key>": identities exposed, ...}, or nothing
# when not computed yet.
exposures_of() {
  fs api "$EB/experiments/$1/exposures/" --jq '.exposures.payload // empty | [.timeseries.points[].new_identities | to_entries[]]
    | group_by(.key) | map({key: .[0].key, value: (map(.value) | add)}) | from_entries'
}

# delivery <results json> <experiment json> <truth metric name>: one
# "PASS|FAIL|WARN <detail>" line comparing, per variant, how many conversions
# of the primary metric reached Flagsmith against a ground-truth metric for the
# same action that is recorded where events cannot get lost (a server, a
# payment webhook). If one variant delivers a different share of its events,
# the primary metric's lift measures delivery, not behaviour. Two-proportion
# z-test against control at p < 0.001 (|z| > 3.29), like the sample ratio check.
delivery() {
  jq -rn --argjson r "$1" --argjson x "$2" --arg t "$3" '
    def pct: . * 1000 | round / 10 | tostring + "%";
    ($x.metrics[0]) as $pm
    | ([$x.metrics[] | select(.metric_name == $t)] | first) as $tm
    | ([$r.payload.metrics[] | select(.metric_id == $pm.metric)] | first) as $p
    | (if $tm == null then null else [$r.payload.metrics[] | select(.metric_id == $tm.metric)] | first end) as $g
    | if $tm == null then "WARN ground truth \($t) is not a metric of this experiment (add it as a secondary metric)"
      elif $tm.metric == $pm.metric then "WARN ground truth \($t) is the primary metric itself; pick a metric recorded elsewhere"
      elif $pm.aggregation != "occurrence" or $tm.aggregation != "occurrence" then "WARN delivery check needs occurrence metrics (\($pm.metric_name) is \($pm.aggregation), \($t) is \($tm.aggregation))"
      elif $p == null or $g == null then "WARN no results for \($pm.metric_name) or \($t) yet"
      else
        ($g.variants | to_entries | map({key, a: ($p.variants[.key].sum // 0), t: .value.sum})) as $rows
        | ($rows | map("\(.key) \(if .t > 0 then (.a / .t | pct) else "-" end) (\(.a | round)/\(.t | round))") | join(", ")) as $shares
        | ($rows | map(select(.key == "control")) | first) as $c
        | if $c == null or ([$rows[].t] | min) < 30 then "WARN too few \($t) conversions to judge delivery (\($shares))"
          else
            ($rows | map(select(.key != "control")
              | ([.a, .t] | min) as $a | ([$c.a, $c.t] | min) as $ca
              | (($a + $ca) / (.t + $c.t)) as $pool
              | (if $pool <= 0 or $pool >= 1 then 0
                 else ($a / .t - $ca / $c.t) / ($pool * (1 - $pool) * (1 / .t + 1 / $c.t) | sqrt) end) as $z
              | {key, z: $z})) as $tests
            | ($tests | map(select((if .z < 0 then -.z else .z end) > 3.29))) as $bad
            | if ($bad | length) > 0 then
                "FAIL share of \($t) conversions with a \($pm.metric_name) event: \($shares); variants deliver different shares of their events (z=\($bad | map(.z * 10 | round / 10 | tostring) | join(","))), so the \($pm.metric_name) lift is biased"
              else "PASS share of \($t) conversions with a \($pm.metric_name) event: \($shares)" end
          end
      end'
}

# srm <split json> <exposures json> [server p-value]: "PASS|FAIL|WARN <detail>".
# srm_p_value is often null (Flagsmith#9128), so without it this runs a
# chi-square test against the configured split at p < 0.001.
srm() {
  jq -rn --argjson s "$1" --argjson e "$2" --arg p "${3:-}" '
    ($s | keys) as $k | ([$k[] | $e[.] // 0] | add) as $n
    | if $n < 100 then "WARN too few exposures to judge (n=\($n))"
      elif $p != "" and $p != "null" then (if ($p | tonumber) < 0.001 then "FAIL p=\($p)" else "PASS p=\($p)" end)
      else ([$k[] | select($s[.] > 0) | (($e[.] // 0) - $n * $s[.] / 100) as $d | $d * $d / ($n * $s[.] / 100)] | add) as $chi
        | ([10.83, 13.82, 16.27, 18.47, 20.52][($k | length) - 2] // 20.52) as $crit
        | "\(if $chi > $crit then "FAIL" else "PASS" end) chi2=\($chi * 100 | round / 100)"
      end'
}
