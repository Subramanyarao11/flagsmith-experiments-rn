#!/bin/sh
# Tests doctor.sh's app scan without a Flagsmith server or credentials.
# Usage: sh skills/flagsmith-experiment/tests/doctor-app.sh (from the repo root)
# Prints one line per case and exits 1 if any case fails.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
doctor="$here/../scripts/doctor.sh"
root=$(cd "$here/../../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
failed=0

# check <name> <expected SUMMARY prefix> <expected grep pattern or -> <doctor args...>
check() {
  name=$1 want=$2 pat=$3; shift 3
  out=$(sh "$doctor" "$@" 2>&1) || true
  got=$(printf '%s\n' "$out" | grep '^SUMMARY' | sed -E 's/ pass.*/ pass/')
  if [ "$got" = "$want" ] && { [ "$pat" = - ] || printf '%s\n' "$out" | grep -qE -- "$pat"; }; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s: want "%s"%s, got:\n%s\n' "$name" "$want" "${pat#-}" "$out"
    failed=1
  fi
}

# The example app identifies with init({ identity }) from a stored ID, sends
# trackEvent(PURCHASE_EVENT) with the name in a constant, and posts
# { event: GROUND_TRUTH_EVENT } to v1/events directly.
check example 'SUMMARY 0 fail, 0 warn, 5 pass' - --app "$root/example" --event purchase --event purchase_confirmed
check example-case 'SUMMARY 1 fail, 0 warn, 3 pass' "^FAIL app:event:Purchase: .*'purchase'" --app "$root/example" --event Purchase

# A React Native app with every mobile pitfall.
mkdir -p "$tmp/bad/src"
printf '%s\n' '{ "dependencies": { "react-native": "0.81.4", "@flagsmith/react-native": "12.6.0" } }' >"$tmp/bad/package.json"
cat >"$tmp/bad/src/flags.ts" <<'EOF'
import flagsmith from '@flagsmith/react-native';
export async function boot() {
  await flagsmith.init({ environmentID: 'x', enableEvents: true });
  await flagsmith.identify(`anon-${Math.random().toString(36).slice(2)}`);
}
export const buy = () => flagsmith.trackEvent('Purchase');
EOF
for pat in '^FAIL app:identity: src/flags.ts' "^FAIL app:event:purchase: .*'Purchase'" '^WARN mobile:event-buffer'; do
  check "bad-app $(printf "%s" "$pat" | cut -d" " -f2 | sed "s/:$//")" 'SUMMARY 2 fail, 1 warn, 1 pass' "$pat" --app "$tmp/bad" --event purchase
done

# init({ identity }) with a runtime ID that is never stored, and an event
# constant inside an object (EVENTS.CHECKOUT).
mkdir -p "$tmp/web/src"
printf '%s\n' '{ "dependencies": { "flagsmith": "11.0.0" } }' >"$tmp/web/package.json"
cat >"$tmp/web/src/app.ts" <<'EOF'
import flagsmith from 'flagsmith';
const EVENTS = { CHECKOUT: 'checkout' };
flagsmith.init({ environmentID: 'x', identity: crypto.randomUUID(), enableEvents: true });
flagsmith.trackEvent(EVENTS.CHECKOUT);
EOF
check init-identity-runtime 'SUMMARY 1 fail, 0 warn, 2 pass' '^FAIL app:identity' --app "$tmp/web" --event checkout

# No identity at all, and an event name the scan cannot resolve.
cat >"$tmp/web/src/app.ts" <<'EOF'
import flagsmith from 'flagsmith';
flagsmith.init({ environmentID: 'x', enableEvents: true });
export const track = (name: string) => flagsmith.trackEvent(name);
EOF
check no-identity 'SUMMARY 1 fail, 1 warn, 1 pass' 'not resolved: name' --app "$tmp/web" --event checkout

# No Flagsmith SDK: app checks are skipped.
check no-sdk 'SUMMARY 0 fail, 0 warn, 0 pass' 'app checks skipped' --app "$tmp" --event purchase

exit $failed
