#!/bin/sh
set -eu

cd "$(dirname "$0")/../../.."
runtime=$(mktemp -d)
trap 'rm -rf "$runtime"' EXIT
status=0
node tools/resource-guard/build.ts 2>"$runtime/usage.log" || status=$?
test "$status" -eq 2
grep -q 'usage: node tools/resource-guard/build.ts OUTPUT_DIR' "$runtime/usage.log"
node tools/resource-guard/build.ts "$runtime"
if node tools/resource-guard/build.ts "$runtime/launch" >/dev/null 2>&1; then
  echo "build unexpectedly accepted a file as the output directory" >&2
  exit 1
fi
ln -s launch "$runtime/work-resource-guard"
ln -s launch "$runtime/install-work-build-shims"
node_modules/.bin/tsc -p tools/resource-guard/tsconfig.json
node_modules/.bin/esbuild --bundle --platform=node --format=esm --target=node24 \
  "--outfile=$runtime/probe.mjs" tools/resource-guard/tests/probe-fixture.ts
WORK_GUARD_TEST_RUNTIME="$runtime" node_modules/.bin/vitest run --root tools resource-guard build-shims
