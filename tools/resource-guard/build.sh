#!/bin/sh
set -eu

output=$1
node_path=$(node -p 'process.execPath')
mkdir -p "$output"
cc -std=c11 -Wall -Wextra -Werror -O2 "-DNODE_BIN=\"$node_path\"" tools/resource-guard/launch.c -o "$output/launch"
node_modules/.bin/esbuild --bundle --platform=node --format=esm --target=node24 --out-extension:.js=.mjs \
  "--outdir=$output" guard=tools/resource-guard/main.ts install=tools/build-shims/install-main.ts shim=tools/build-shims/shim-main.ts
