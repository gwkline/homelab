#!/bin/sh
# Install the opencode CLI's api-key auth. Sourced by init-workspace.sh.
# $1 is the value of OPENCODE_API_KEY; absent/empty leaves any existing
# interactive `opencode auth login` state untouched (both shapes can coexist
# on the same auth.json, but the env var is the source of truth when set).
install_opencode_auth() {
  key="${1:-}"
  [ -n "${key}" ] || return 0
  auth_dir="${HOME}/.local/share/opencode"
  mkdir -p "${auth_dir}"
  # Opaque api keys can legally contain the two JSON-significant chars.
  esc_key=$(printf '%s' "${key}" | sed 's/\\/\\\\/g; s/"/\\"/g')
  printf '{"opencode":{"type":"api","key":"%s"}}\n' "${esc_key}" > "${auth_dir}/auth.json"
  chmod 600 "${auth_dir}/auth.json" 2>/dev/null || true
  echo "[t3code] opencode auth installed from OPENCODE_API_KEY"
}
