#!/bin/sh
# Prove the Console Kind runtime smoke refuses unsafe contexts before writes.
set -eu
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT_FIXTURE=console-e2e-watch-fixture
PLAYWRIGHT_FIXTURE=console-e2e-watch-fixture
grep -q "^FIXTURE=${SCRIPT_FIXTURE}$" "$ROOT/scripts/console-e2e-smoke.sh"
grep -q "const fixture = \"${PLAYWRIGHT_FIXTURE}\";" "$ROOT/apps/console/e2e/runtime/console-runtime.spec.ts"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STUBS="$WORK/bin"
mkdir -p "$STUBS"

cat >"$STUBS/kind" <<'STUB'
#!/bin/sh
case "$1 $2" in
  "get clusters") printf '%s\n' console-runtime-e2e ;;
  "export kubeconfig")
    shift 2
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --kubeconfig ]; then shift; : >"$1"; exit 0; fi
      shift
    done
    exit 1
    ;;
  *) exit 1 ;;
esac
STUB
cat >"$STUBS/docker" <<'STUB'
#!/bin/sh
exit 0
STUB
cat >"$STUBS/node" <<'STUB'
#!/bin/sh
exit 0
STUB
cat >"$STUBS/curl" <<'STUB'
#!/bin/sh
exit 0
STUB
cat >"$STUBS/kubectl" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$STUB_LOG"
case "$1 $2" in
  "config current-context") printf '%s\n' "${STUB_CONTEXT:-kind-console-runtime-e2e}" ;;
  "config view") printf '%s\n' 'https://127.0.0.1:6443' ;;
  "get namespace") [ "${STUB_NAMESPACE_EXISTS:-0}" = 1 ] ;;
  "get serviceaccount/console"|"get clusterrole/console-reader"|"get clusterrolebinding/console-reader") exit 1 ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$STUBS"/*

expect_refusal() {
  label="$1"
  shift
  : >"$WORK/calls"
  if env PATH="$STUBS:$PATH" STUB_LOG="$WORK/calls" "$@" sh "$ROOT/scripts/console-e2e-smoke.sh" >"$WORK/$label.out" 2>&1; then
    echo "FAIL: smoke accepted unsafe case $label" >&2
    exit 1
  fi
  if grep -Eq '^(create|apply|delete|patch|replace|run|port-forward) ' "$WORK/calls"; then
    echo "FAIL: smoke performed a mutating kubectl operation for $label" >&2
    cat "$WORK/calls" >&2
    exit 1
  fi
}

expect_refusal no-opt-in env KUBECONFIG=/tmp/user-kubeconfig
expect_refusal wrong-context env KUBECONFIG=/tmp/user-kubeconfig CONSOLE_E2E_DISPOSABLE=1 STUB_CONTEXT=production
expect_refusal existing-namespace env KUBECONFIG=/tmp/user-kubeconfig CONSOLE_E2E_DISPOSABLE=1 STUB_NAMESPACE_EXISTS=1

grep -q 'set CONSOLE_E2E_DISPOSABLE=1' "$WORK/no-opt-in.out"
grep -q 'not kind-console-runtime-e2e' "$WORK/wrong-context.out"
grep -q 'namespace agents already exists' "$WORK/existing-namespace.out"
echo 'console-e2e-context.test.sh: safe refusals verified'
