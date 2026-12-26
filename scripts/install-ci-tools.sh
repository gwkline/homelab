#!/bin/sh
# Compatibility entry point for environment blueprints.
set -eu
bindir="${1:?usage: install-ci-tools.sh <bindir>}"
root="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"

# Fresh blueprint initialization can run before npm maintenance.
if [ ! -d "$root/node_modules/effect" ] || [ ! -d "$root/node_modules/@effect/platform-node" ]; then
  # renovate: datasource=npm depName=bun
  BUN_VERSION=1.5.0
  (cd "$root" && npx --yes "bun@$BUN_VERSION" install --frozen-lockfile --ignore-scripts)
fi

exec node "${root}/tools/fetch-pinned/src/main.ts" install ci-tools --bindir "$bindir"
