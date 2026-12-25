#!/usr/bin/env bash
# Put the Bun pinned in .github/bun-cli/package-lock.json on a Linux x64
# runner's PATH. Fetching the locked platform tarball directly takes a fraction
# of `npm ci --prefix .github/bun-cli`, and the lockfile stays the one pin.
# The repository's Actions allowlist excludes oven-sh/setup-bun.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
read -r url integrity < <(
  jq -er '.packages["node_modules/@oven/bun-linux-x64"] | "\(.resolved) \(.integrity)"' \
    "$root/.github/bun-cli/package-lock.json"
)

dir="$RUNNER_TEMP/bun"
mkdir -p "$dir"
curl -fsSL --retry 3 --retry-all-errors --max-time 60 -o "$dir/bun.tgz" "$url"
actual="sha512-$(openssl dgst -sha512 -binary "$dir/bun.tgz" | openssl base64 -A)"
if [ "$actual" != "$integrity" ]; then
  echo "install-bun: $url has integrity $actual, lockfile pins $integrity" >&2
  exit 1
fi
tar -xzf "$dir/bun.tgz" -C "$dir" --strip-components=2 package/bin/bun
ln -sf bun "$dir/bunx"
echo "$dir" >> "$GITHUB_PATH"
