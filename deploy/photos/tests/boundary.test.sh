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
python3 -B deploy/photos/tests/boundary.py "$tmp/base.json" "$tmp/home.json"
