#!/usr/bin/env bash
# Put the pinned Cosign binary on a Linux x64 runner's PATH. Fetching and
# verifying the release binary directly lets publish overlap Cosign install
# with Bun setup and registry login.
set -euo pipefail

# renovate: datasource=github-releases depName=sigstore/cosign
version="v2.6.5"
sha256="c3b4f5410e608af03a5eb0aaac84a4313d8da131248e08ff1759ac70c79d1644"
url="https://github.com/sigstore/cosign/releases/download/${version}/cosign-linux-amd64"

dir="$RUNNER_TEMP/cosign"
mkdir -p "$dir"
curl -fsSL --retry 3 --retry-all-errors --max-time 60 -o "$dir/cosign" "$url"
actual="$(sha256sum "$dir/cosign" | awk '{print $1}')"
if [ "$actual" != "$sha256" ]; then
  echo "install-cosign: $url has sha256 $actual, expected $sha256" >&2
  exit 1
fi
chmod +x "$dir/cosign"
echo "$dir" >> "$GITHUB_PATH"
