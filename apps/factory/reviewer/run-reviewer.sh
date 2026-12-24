#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
case "$SCRIPT_DIR" in
  /reviewer) SCRIPT_DIR=/app/apps/factory/reviewer ;;
esac
exec node "${SCRIPT_DIR}/reviewer.ts" "$@"
