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
# environment-scoped Admin API path). Dies with a fix when something is unset.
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
