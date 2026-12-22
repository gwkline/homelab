#!/usr/bin/env bash
# Day-zero launcher for Effect v4 host bootstrap (tools/host-ops/src/bootstrap-main.ts).
# Ensures Node 24 and workspace dependencies are present on a fresh Ubuntu 24.04
# box, then hands off all host bootstrap logic to Effect.
# Usage:
#   bootstrap.sh server            # control-plane (first node only)
#   bootstrap.sh agent <server-ip> # join an existing cluster
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"

need_node24() {
  command -v node >/dev/null 2>&1 || return 0
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "${major:-0}" -lt 24 ]
}

if need_node24; then
  echo "==> installing Node.js 24 (required for Effect host bootstrap)"
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

if [ ! -d "$REPO_DIR/node_modules/effect" ]; then
  echo "==> installing workspace dependencies"
  (cd "$REPO_DIR" && ONNXRUNTIME_NODE_INSTALL=skip npm ci --ignore-scripts --no-audit --no-fund)
fi

exec node "$REPO_DIR/tools/host-ops/src/bootstrap-main.ts" "$@"
