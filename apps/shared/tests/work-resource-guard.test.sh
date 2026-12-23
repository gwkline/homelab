#!/bin/sh
set -eu

cd "$(dirname "$0")/../../.."
runtime=$(mktemp -d)
trap 'rm -rf "$runtime"' EXIT
sh tools/resource-guard/build.sh "$runtime"
ln -s launch "$runtime/work-resource-guard"
ln -s launch "$runtime/install-work-build-shims"
node_modules/.bin/tsc -p tools/resource-guard/tsconfig.json
node_modules/.bin/esbuild --bundle --platform=node --format=esm --target=node24 \
  "--outfile=$runtime/probe.mjs" tools/resource-guard/tests/probe-fixture.ts
WORK_GUARD_TEST_RUNTIME="$runtime" node_modules/.bin/vitest run --root tools resource-guard build-shims
