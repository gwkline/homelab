#!/usr/bin/env bash
# Runs all shell fixture tests in parallel with buffered per-test output.
# Usage: ./scripts/run-shell-fixtures.sh [test ...]
set -euo pipefail

cd "$(dirname "$0")/.."

if (($# > 0)); then
  tests=("$@")
else
  shopt -s nullglob
  tests=(apps/*/tests/*.test.sh apps/factory/*/tests/*.test.sh deploy/*/tests/*.test.sh)
fi

if ((${#tests[@]} == 0)); then
  echo "no shell fixture tests found" >&2
  exit 1
fi

cpus="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"
jobs="${SHELL_FIXTURE_JOBS:-$((cpus * 2))}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

declare -a pids=()
declare -a names=()
declare -a logs=()

running=0
for idx in "${!tests[@]}"; do
  t="${tests[$idx]}"
  log="$work/${idx}.log"
  sh "$t" >"$log" 2>&1 &
  pids+=("$!")
  names+=("$t")
  logs+=("$log")
  running=$((running + 1))
  if ((running >= jobs)); then
    wait -n || true
    running=$((running - 1))
  fi
done

failed=0
for idx in "${!pids[@]}"; do
  rc=0
  wait "${pids[$idx]}" || rc=$?
  echo "==> ${names[$idx]}"
  cat "${logs[$idx]}"
  if ((rc != 0)); then
    echo "FAIL: ${names[$idx]} (exit $rc)" >&2
    failed=1
  fi
done

exit "$failed"
