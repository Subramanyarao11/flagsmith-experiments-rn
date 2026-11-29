#!/bin/sh
# Read-only health check of a Flagsmith experiment and the app sending its events.
# Usage: doctor.sh [<feature>] [--refresh] [--app DIR] [--event NAME]...
#   --refresh     ask Flagsmith to recompute exposures and results first
#                 (allowed about once every 5 minutes; changes no configuration)
#   --app DIR     the app's source folder to scan (default: current folder)
#   --event NAME  also check that the code sends this event (repeatable)
# Without <feature>, only the app code is scanned (no server, no credentials).
# Prints only WARN and FAIL lines, each with its fix, then one SUMMARY line.
# Exits 0 once the checks have run (the SUMMARY line carries the verdict) and
# 1 only when they could not run.
set -eu
. "$(dirname "$0")/lib.sh"

usage="usage: doctor.sh [<feature>] [--refresh] [--app DIR] [--event NAME]..."
feature="" refresh=no app=. events=""
case "${1:-}" in -*|"") ;; *) feature=$1; shift ;; esac
while [ $# -gt 0 ]; do
  case "$1" in
    --refresh) refresh=yes ;;
    --app) [ $# -ge 2 ] || die "$usage"; app=$2; shift ;;
    --event) [ $# -ge 2 ] || die "$usage"; events="$events$2
"; shift ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
[ -n "$feature" ] || [ -n "$events" ] || [ "$app" != . ] || die "$usage"

fails=0 warns=0 passes=0 facts=""
fail() { line FAIL "$@"; fails=$((fails + 1)); }
warn() { line WARN "$@"; warns=$((warns + 1)); }
pass() { passes=$((passes + 1)); [ -z "${1:-}" ] || facts="$facts${facts:+; }$1"; }

if [ -n "$feature" ]; then
ctx
fid=$(fs feature get "$feature" --jq .id) || die "flag $feature not found in project $PROJECT_NAME"
ex=$(experiment_for "$fid")
[ -n "$ex" ] || die "no experiment on $feature in $ENV_NAME. Set one up first (scripts/apply.sh)"
xid=${ex%% *}
x=$(fs api "$EB/experiments/$xid/") || die "cannot read experiment $xid"

# Server side -----------------------------------------------------------------
status=$(printf '%s' "$x" | jq -r .status)
case "$status" in
  running) pass "experiment $xid running" ;;
  created) fail experiment "$xid is created but not started, so nobody is enrolled" "flagsmith api $EB_SHOWN/experiments/$xid/start/ -X POST (after approval)" ;;
  *) warn experiment "$xid is $status; no new exposures are recorded" ;;
esac

nokey=$(printf '%s' "$x" | jq -r '[.experiment_rollout.multivariate_feature_state_values[].multivariate_feature_option] as $in
  | [.feature.multivariate_options[] | select((.id as $i | $in | index($i)) and ((.key // "") == "")) | "\(.id)=\(.string_value // .integer_value // .boolean_value)"] | join(", ")')
if [ -n "$nokey" ]; then
  fail variant-keys "variants without a key: $nokey; Flagsmith then counts no exposures for any arm, and exposures sent meanwhile stay uncounted" \
    "add a key to each (references/api.md#variant-key); it applies immediately"
else
  pass
fi

wh=$(fs api "$EB/warehouse-connections/" --jq '[.[] | select(.status == "connected")] | first // empty
  | "\(.id) \(.total_events_received // 0)"') || wh=""
names=""
if [ -z "$wh" ]; then
  fail events "no connected warehouse, so the events endpoint rejects SDK events" "run scripts/preflight.sh for the exact fix"
else
  set -- $wh
  if [ "$2" -gt 0 ]; then
    pass "$2 events"
  else
    fail events "none received yet" "init the SDK with enableEvents: true (and eventProcessorConfig.eventsApiUrl when self-hosted), identify() the user, then use the app"
  fi
  names=$(fs api "$EB/warehouse-connections/$1/events/" --jq '.events[]') || names=""
fi

# Without a warehouse the received event names cannot be read, so the name
# checks below would only repeat the warehouse FAIL.
if [ -z "$wh" ]; then
  facts="$facts${facts:+; }event names not checked (no warehouse)"
elif printf '%s\n' "$names" | grep -qx '\$flag_exposure'; then
  pass
else
  fail exposure-events "no \$flag_exposure events" "read the flag with flagsmith.getExperimentFlag('$feature') after identify(), not getValue/hasFeature"
fi

for mid in $(printf '%s' "$x" | jq -r '.metrics[].metric'); do
  m=$(fs api "$EB/experiment-metrics/$mid/" --jq '"\(.name)\t\(.definition.event)"') || continue
  mname=$(printf '%s' "$m" | cut -f1) mev=$(printf '%s' "$m" | cut -f2)
  events="$events$mev
"
  if [ -z "$wh" ]; then
    :
  elif printf '%s\n' "$names" | grep -qxF -- "$mev"; then
    pass
  elif near=$(printf '%s\n' "$names" | grep -ixF -- "$mev" | head -1) && [ -n "$near" ]; then
    fail "metric:$mname" "metric counts \"$mev\" but the app sends \"$near\" (names are case-sensitive; unmatched events are dropped)" \
      "change the app to trackEvent('$mev'), or create a metric for \"$near\""
  else
    got=$(printf '%s\n' "$names" | grep -v '^\$' | head -5 | paste -sd, - || true)
    fail "metric:$mname" "no \"$mev\" events received (got: ${got:-none})" "call flagsmith.trackEvent('$mev') where the conversion happens (if you just sent some, rerun in a minute: the name list lags)"
  fi
done

# Without a warehouse there is nothing to recompute, and the wait below would
# only time out.
if [ "$refresh" = yes ] && [ -z "$wh" ]; then
  facts="$facts${facts:+; }refresh skipped (no warehouse)"
elif [ "$refresh" = yes ]; then
  fs api "$EB/experiments/$xid/exposures/refresh/" -X POST >/dev/null || warn refresh "refused (limit: about once per 5 minutes); using the last computed numbers"
  fs api "$EB/experiments/$xid/results/refresh/" -X POST >/dev/null || true
  i=0
  while [ $i -lt 20 ]; do
    pending=$(fs api "$EB/experiments/$xid/exposures/" --jq '.exposures | (.as_of // "") < (.refresh_requested_at // "")') || pending=false
    [ "$pending" = true ] || break
    sleep 3
    i=$((i + 1))
  done
fi
expo=$(exposures_of "$xid") || expo=""
if [ -z "$expo" ] && [ -z "$wh" ]; then
  : # the warehouse FAIL above explains it
elif [ -z "$expo" ]; then
  warn exposures "not computed yet" "rerun with --refresh"
else
  split=$(split_of "$x")
  zero=$(jq -rn --argjson s "$split" --argjson e "$expo" '[$s | keys[] | select(($e[.] // 0) == 0)] | join(", ")')
  counts=$(jq -rn --argjson s "$split" --argjson e "$expo" '[$s | keys[] | "\(.)=\($e[.] // 0)"] | join(" ")')
  if [ -n "$zero" ]; then
    fail exposures "$counts; none for: $zero" "check that users in every variant reach the getExperimentFlag call"
  else
    pass "exposures $counts"
  fi
  p=$(fs api "$EB/experiments/$xid/results/" --jq '.results.payload.srm_p_value // empty') || p=""
  v=$(srm "$split" "$expo" "$p")
  case "$v" in
    FAIL*) fail sample-ratio "${v#FAIL } vs the configured split: assignment or exposure logging is biased" \
      "make sure every variant calls getExperimentFlag the same way and nothing filters users per variant" ;;
    PASS*) pass "sample ratio ${v#PASS }" ;;
    *) warn sample-ratio "${v#WARN }" ;;
  esac
fi
fi # server side

# App code (static scan of $app; heuristics, so WARN where unsure) -------------
src() { # src <grep args>: grep the app's own JS/TS sources
  find "$app" \( -name node_modules -o -name .git -o -name dist -o -name build -o -name .expo \
    -o -name ios -o -name android -o -name coverage -o -name .claude -o -name .agents \) -prune -o \
    -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' \) ! -name '*.d.ts' \
    -exec grep "$@" {} + 2>/dev/null || true
}
if [ ! -f "$app/package.json" ] || [ -z "$(src -lE "from ['\"](flagsmith|@flagsmith/[a-z-]+)['\"]|require\(['\"](flagsmith|@flagsmith/)")" ]; then
  facts="$facts${facts:+; }app checks skipped (no Flagsmith SDK in $app; pass --app)"
else
  rn=no
  grep -Eq '"(react-native|expo)"[[:space:]]*:' "$app/package.json" && rn=yes

  if [ -n "$(src -lE 'enableEvents[[:space:]]*:[[:space:]]*true')" ]; then pass; else
    fail app:enable-events "no enableEvents: true in flagsmith.init, so exposures and trackEvent are not sent" "add it to the existing init (references/instrument.md)"
  fi

  # identify(<id>), or init({ identity: <id> }) which the SDK also supports.
  ids=$( (src -lE '\.identify\('; src -lE '(^|[^A-Za-z0-9_$.])identity[[:space:]]*:' | while read -r f; do
    grep -q '\.init(' "$f" && printf '%s\n' "$f"; done) | sort -u)
  if [ -z "$ids" ]; then
    fail app:identify "no identify() call or init({ identity }); anonymous users are never enrolled or counted" "call flagsmith.identify(<stable user id>) after sign-in, before the flag is read"
  else
    bad=""
    for f in $ids; do
      if grep -Eq 'Math\.random|randomUUID|uuidv4\(|uuid\(\)|v4\(\)|nanoid\(|Date\.now\(\)' "$f" &&
        ! grep -Eiq 'AsyncStorage|SecureStore|MMKV|getItem|setItem|localStorage|Keychain|storage\.' "$f"; then
        bad="$bad${bad:+, }${f#"$app"/}"
      fi
    done
    if [ -n "$bad" ]; then
      fail app:identity "$bad identifies with an ID generated at runtime and never stored, so every launch is a new user (inflated exposures, users switching variants)" \
        "identify with the signed-in user's ID, or store the generated ID once (AsyncStorage/SecureStore) and reuse it"
    else
      pass
    fi
  fi

  # Event names sent with trackEvent(<name>), or as { event: <name> } in a file
  # that posts to the events API (v1/events) directly. <name> is a string
  # literal or a simple constant (PURCHASE or EVENTS.PURCHASE, defined as
  # PURCHASE = 'purchase' or PURCHASE: 'purchase').
  args=$( (src -ohE "trackEvent\([[:space:]]*[^,)[:space:]]+" | sed -E 's/^trackEvent\([[:space:]]*//'
    for f in $(src -l 'v1/events'); do
      grep -ohE "(^|[^A-Za-z0-9_\$])event[[:space:]]*:[[:space:]]*[^,}[:space:]]+" "$f" | sed -E 's/.*event[[:space:]]*:[[:space:]]*//'
    done) | sort -u)
  sent=$(printf '%s\n' "$args" | grep -E "^['\"\`]" | sed -E "s/^['\"\`]//; s/['\"\`].*//" || true)
  unresolved=""
  for id in $(printf '%s\n' "$args" | grep -E '^[A-Za-z_$][A-Za-z0-9_$.]*$' | sed -E 's/.*\.//' | sort -u); do
    v=$(src -ohE "(^|[^A-Za-z0-9_\$])${id}[[:space:]]*[:=][[:space:]]*['\"\`][^'\"\`]+['\"\`]" |
      sed -E "s/.*[:=][[:space:]]*['\"\`]//; s/['\"\`]\$//" | sort -u)
    if [ -n "$v" ]; then sent="$sent
$v"; else unresolved="$unresolved${unresolved:+,}$id"; fi
  done
  sent=$(printf '%s\n' "$sent" | grep -v '^$' | sort -u || true)
  for mev in $events; do
    if printf '%s\n' "$sent" | grep -qxF -- "$mev"; then
      pass
    elif near=$(printf '%s\n' "$sent" | grep -ixF -- "$mev" | head -1) && [ -n "$near" ]; then
      fail "app:event:$mev" "the code sends '$near' but the metric counts \"$mev\"; Flagsmith drops it silently" "rename it to '$mev' in the code"
    else
      warn "app:event:$mev" "nothing in the code sends '$mev' (sent: $(printf '%s' "$sent" | paste -sd, - || true)${unresolved:+; not resolved: $unresolved})" "add it where the conversion happens, or check by hand if the name is built at runtime"
    fi
  done

  if [ "$rn" = yes ]; then
    if [ -n "$(src -l createDurableEvents)" ] && { grep -q '@subramanyarao11/flagsmith-experiments-rn' "$app/package.json" ||
      [ -n "$(src -l '@subramanyarao11/flagsmith-experiments-rn')" ]; }; then
      pass
    else
      flushed=""
      for f in $(src -lE 'AppState'); do
        grep -Eq 'flushEvents\(|flagsmith\.close\(' "$f" && flushed=$f
      done
      if [ -n "$flushed" ]; then
        warn mobile:event-buffer "${flushed#"$app"/} flushes on background, but unsent events stay in memory and are lost if the app is killed or offline" \
          "for events that survive, suggest @subramanyarao11/flagsmith-experiments-rn (community package; add only on a yes)"
      else
        warn mobile:event-buffer "React Native app with the stock in-memory event buffer and no flush on background: events are lost when the app is killed, backgrounded or offline" \
          "suggest @subramanyarao11/flagsmith-experiments-rn (community package, persists and redelivers; add only on a yes)"
      fi
    fi
  fi

  # Web SDK: events wait in memory until the next flush, so a closed tab loses
  # them. Fine if a file flushes on pagehide/visibilitychange, or the package persists them.
  if grep -q '"@flagsmith/flagsmith"[[:space:]]*:' "$app/package.json" &&
    [ -n "$(src -lE 'enableEvents[[:space:]]*:[[:space:]]*true')" ]; then
    flushed=""
    for f in $(src -lE 'pagehide|visibilitychange'); do
      grep -q 'flush' "$f" && flushed=$f
    done
    if [ -n "$flushed" ] || grep -q '@subramanyarao11/flagsmith-experiments-rn' "$app/package.json" ||
      [ -n "$(src -l '@subramanyarao11/flagsmith-experiments-rn')" ]; then
      pass
    else
      warn mobile:event-buffer-web "web SDK keeps events in memory for up to flushInterval; a closed tab loses them (flagsmith-js-client#445)" \
        "lower eventProcessorConfig.flushInterval, and persist events with @subramanyarao11/flagsmith-experiments-rn: createDurableEvents({ storage: webStorage() }) (community package; add only on a yes)"
    fi
  fi
fi

printf 'SUMMARY %s fail, %s warn, %s pass%s\n' "$fails" "$warns" "$passes" "${facts:+: $facts}"
