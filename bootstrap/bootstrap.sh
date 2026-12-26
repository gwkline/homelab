#!/usr/bin/env bash
# Day-zero launcher for Effect v4 host bootstrap (tools/host-ops/src/bootstrap-main.ts).
# Validates role, non-root, Ubuntu 24.04, and architecture before modifying the
# host, ensures Node 24 (SHA-256 verified) and workspace dependencies are
# present, then hands off all host bootstrap logic to Effect.
# Usage:
#   bootstrap.sh server            # initialize embedded etcd
#   bootstrap.sh server <server-ip> # join as another control-plane node
#   bootstrap.sh agent <server-ip>  # join as a worker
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

# Pinned official Node.js 24 tarball + SHA-256 (per architecture).
NODE_VERSION="${NODE_VERSION:-v24.24.0}"
NODE_SHA256_AMD64="${NODE_SHA256_AMD64:-e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17}"
NODE_SHA256_ARM64="${NODE_SHA256_ARM64:-1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31}"

need_node24() {
  command -v node >/dev/null 2>&1 || return 0
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "${major:-0}" -lt 24 ]
}

if need_node24; then
  echo "==> installing Node.js ${NODE_VERSION} (SHA-256 verified)"
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl xz-utils
  case "$ARCH" in
    amd64)
      NODE_ARCH="x64"
      NODE_SHA256="$NODE_SHA256_AMD64"
      ;;
    arm64)
      NODE_ARCH="arm64"
      NODE_SHA256="$NODE_SHA256_ARM64"
      ;;
  esac
  NODE_TARBALL="node-${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
  NODE_URL="https://nodejs.org/dist/${NODE_VERSION}/${NODE_TARBALL}"
  TMP_NODE="$(mktemp -d)"
  trap 'rm -rf "$TMP_NODE"' EXIT
  curl -fsSL "$NODE_URL" -o "$TMP_NODE/$NODE_TARBALL"
  printf '%s  %s\n' "$NODE_SHA256" "$TMP_NODE/$NODE_TARBALL" | sha256sum -c -
  sudo tar --no-same-owner --owner=root --group=root -xJf "$TMP_NODE/$NODE_TARBALL" -C /usr/local --strip-components=1
  rm -rf "$TMP_NODE"
  trap - EXIT
fi

if [ ! -d "$REPO_DIR/node_modules/effect" ]; then
  # renovate: datasource=npm depName=bun
  BUN_VERSION=1.5.0
  echo "==> installing workspace dependencies"
  (cd "$REPO_DIR" && npx --yes "bun@$BUN_VERSION" install --frozen-lockfile --ignore-scripts)
fi

exec node "$REPO_DIR/tools/host-ops/src/bootstrap-main.ts" "$@"
