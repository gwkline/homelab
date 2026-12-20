#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export KUBECONFIG=/dev/null
for target in deploy/photos/base clusters/home; do
  kubectl kustomize "$target" > "$tmp/render.yaml"
  kubectl label --local -f "$tmp/render.yaml" verify=render -o json > "$tmp/objects"
  jq -s . "$tmp/objects" > "$tmp/${target##*/}.json"
done
kubectl label --local -f deploy/photos/credentials.yaml verify=render -o json > "$tmp/credentials"
jq -s . "$tmp/credentials" > "$tmp/credentials.json"
python3 -B deploy/photos/tests/boundary.py "$tmp/base.json" "$tmp/home.json" "$tmp/credentials.json"

# Run the exact script shipped in the rendered settings. The disposable
# directory represents the root-disk fallback when a mount is absent.
jq -jer '.[] | select(.kind == "ConfigMap") | .data["check-media.mjs"]' "$tmp/base.json" > "$tmp/check-media.mjs"
volume="$tmp/private-volume"
mkdir "$volume"
id=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
refuse() {
  if PHOTOS_VOLUME_ID="$1" node "$tmp/check-media.mjs" "$volume" >"$tmp/message" 2>&1; then
    echo "unexpected Photos startup" >&2
    exit 1
  fi
  test "$(cat "$tmp/message")" = 'Photos media verification failed. Check the storage mount.'
}
refuse "$id"
test -z "$(ls -A "$volume")"
mkdir "$volume/library"
refuse "$id"
marker="$volume/.photos-volume"
printf '%s\n' "$id" > "$marker"
PHOTOS_VOLUME_ID="$id" node "$tmp/check-media.mjs" "$volume"
refuse ""
refuse bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee
mv "$volume/library" "$tmp/elsewhere"
refuse "$id"
ln -s "$tmp/elsewhere" "$volume/library"
refuse "$id"
unlink "$volume/library"
mv "$tmp/elsewhere" "$volume/library"
mv "$marker" "$tmp/other"
ln -s "$tmp/other" "$marker"
refuse "$id"
unlink "$marker"
ln "$tmp/other" "$marker"
refuse "$id"
