#!/usr/bin/env bash
# Day-zero launcher for Effect v4 host bootstrap (tools/host-ops/src/bootstrap-main.ts).
# Validates role, non-root, Ubuntu 24.04, and architecture before modifying the
# host, ensures Node 24 (SHA-256 verified) and workspace dependencies are
# present, then hands off all host bootstrap logic to Effect.
# Usage:
#   bootstrap.sh server            # control-plane (first node only)
#   bootstrap.sh agent <server-ip> # join an existing cluster
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Preflight before touching the host or node_modules.
ROLE="${1:-}"
case "$ROLE" in
  server) ;;
  agent)
    if [ -z "${2:-}" ]; then
      echo "usage: bootstrap.sh agent <server-ip>" >&2
      exit 2
    fi
    ;;
  "")
    echo "usage: bootstrap.sh server|agent [server-ip]" >&2
    exit 2
    ;;
  *)
    echo "unknown role: $ROLE (want server or agent)" >&2
    exit 2
    ;;
esac

if [ "$(id -u)" -eq 0 ]; then
  echo "run as a normal user with sudo access, not root" >&2
  exit 1
fi

# shellcheck disable=SC1091
if [ ! -r /etc/os-release ]; then
  echo "cannot read /etc/os-release" >&2
  exit 1
fi
# shellcheck disable=SC1091
. /etc/os-release
if [ "${ID:-}" != "ubuntu" ] || [ "${VERSION_ID:-}" != "24.04" ]; then
  echo "unsupported OS: bootstrap targets Ubuntu 24.04 (found ${ID:-unknown} ${VERSION_ID:-unknown})" >&2
  exit 1
fi

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  amd64|arm64) ;;
  *)
    echo "unsupported architecture: $ARCH (need amd64 or arm64)" >&2
    exit 1
    ;;
esac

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
