#!/usr/bin/env bash
# Runs all shell fixture tests in parallel with buffered per-test output.
# Usage: ./scripts/run-shell-fixtures.sh [test ...]
set -euo pipefail

exec node "$(dirname "$0")/ci/run-shell-fixtures.ts" "$@"
