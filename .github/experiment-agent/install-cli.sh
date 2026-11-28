#!/bin/sh
# Installs the pinned Flagsmith CLI on a Linux x86_64 runner and checks its
# SHA-256 against the value below (from the release's checksums.txt).
# Usage: install-cli.sh
set -eu
version=2.0.0
sha256=7f7cf6f67682b369dbb33c6f7a11e5edb558397b26852409c46f931236aed179
file=flagsmith_${version}_linux_amd64.tar.gz
dir=$(mktemp -d)
curl -fsSL --proto '=https' -o "$dir/$file" "https://github.com/Flagsmith/flagsmith-cli/releases/download/v$version/$file"
printf '%s  %s\n' "$sha256" "$dir/$file" | sha256sum -c -
tar -xzf "$dir/$file" -C "$dir" flagsmith
sudo install -m 0755 "$dir/flagsmith" /usr/local/bin/flagsmith
flagsmith --version
