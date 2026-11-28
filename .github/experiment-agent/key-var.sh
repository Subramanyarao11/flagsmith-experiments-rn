#!/bin/sh
# Prints the name of the environment variable the Flagsmith CLI reads the API
# key from for an instance URL: FLAGSMITH_API_KEY for Flagsmith Cloud, else a
# host-scoped name (https://my-flags.example.com -> FLAGSMITH_API_KEY_my__flags_example_com).
# Usage: key-var.sh <FLAGSMITH_API_URL>
set -eu
host=$(printf '%s' "$1" | sed -E 's#^[a-z]+://##; s#/.*$##')
case "$host" in
  '' | api.flagsmith.com) echo FLAGSMITH_API_KEY ;;
  *) printf 'FLAGSMITH_API_KEY_%s\n' "$(printf '%s' "$host" | sed -e 's/-/__/g' -e 's/[^A-Za-z0-9_]/_/g')" ;;
esac
