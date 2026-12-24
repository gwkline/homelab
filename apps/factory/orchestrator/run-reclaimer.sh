#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
if [ -f "$SCRIPT_DIR/reclaimer.mjs" ]; then
  exec node "$SCRIPT_DIR/reclaimer.mjs" "$@"
fi
exec node "$SCRIPT_DIR/reclaimer.ts" "$@"
