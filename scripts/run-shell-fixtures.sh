#!/usr/bin/env bash
# Runs all shell fixture tests in parallel with buffered per-test output.
# Usage: ./scripts/run-shell-fixtures.sh [test ...]
set -euo pipefail

cd "$(dirname "$0")/.."

if (($# > 0)); then
  tests=("$@")
else
  shopt -s nullglob
  tests=()
  declare -A prioritized=()
  for t in \
    apps/factory/worker/tests/entrypoint.test.sh \
    apps/shared/tests/work-resource-guard.test.sh \
    apps/t3code/tests/agent-state.test.sh \
    apps/photos/tests/reports.test.sh \
    apps/factory/orchestrator/tests/knowledge-context.test.sh; do
    [[ -f "$t" ]] || continue
    tests+=("$t")
    prioritized[$t]=1
  done
  for t in apps/*/tests/*.test.sh apps/factory/*/tests/*.test.sh deploy/*/tests/*.test.sh; do
    [[ -z ${prioritized[$t]+x} ]] && tests+=("$t")
  done
fi

if ((${#tests[@]} == 0)); then
  echo "no shell fixture tests found" >&2
  exit 1
fi

jobs="${SHELL_FIXTURE_JOBS:-$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

declare -a pids=()
declare -a names=()
declare -a logs=()

for idx in "${!tests[@]}"; do
  while (($(jobs -rp | wc -l) >= jobs)); do
    wait -n || true
  done
  t="${tests[$idx]}"
  log="$work/${idx}.log"
  sh "$t" >"$log" 2>&1 &
  pids+=("$!")
  names+=("$t")
  logs+=("$log")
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
