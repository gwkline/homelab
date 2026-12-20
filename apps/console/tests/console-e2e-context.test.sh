#!/bin/sh
# Prove the Console Kind runtime smoke refuses unsafe contexts before writes.
set -eu
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT_FIXTURE=console-e2e-watch-fixture
PLAYWRIGHT_FIXTURE=console-e2e-watch-fixture
grep -q "^FIXTURE=${SCRIPT_FIXTURE}$" "$ROOT/scripts/console-e2e-smoke.sh"
grep -q "const fixture = \"${PLAYWRIGHT_FIXTURE}\";" "$ROOT/apps/console/e2e/runtime/console-runtime.spec.ts"
grep -q "can_i_probe \"\$verb\" \"\$resource\"" "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can list ingresses.networking.k8s.io yes' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can list events.events.k8s.io no' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can list deployments.apps yes' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q "can_subresource get pods log yes -n \"\$NS\"" "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can_subresource get pods log yes -n sandbox' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can_subresource get pods log no -n photos' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can_subresource get pods log no --all-namespaces' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can_subresource create pods exec no' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'can_subresource get nodes proxy no' "$ROOT/scripts/console-e2e-smoke.sh"
grep -q 'trap on_error ERR' "$ROOT/scripts/console-e2e-smoke.sh"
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
  "get namespace") [ "$3" != sandbox ] || exit "${STUB_SANDBOX_STATUS:-1}"; [ "${STUB_NAMESPACE_EXISTS:-0}" = 1 ] ;;
  "get clusterrole/console-logs"|"get serviceaccount/console"|"get clusterrole/console-reader"|"get clusterrolebinding/console-reader") exit 1 ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$STUBS"/*

# kubectl auth can-i returns 1 for a valid denial. The smoke must retain and
# compare that status instead of letting set -e stop on the capture assignment.
. "$ROOT/scripts/lib/can-i.sh"
# shellcheck disable=SC2329 # Called by can_i_probe in the sourced helper.
kubectl() {
  case "$STUB_CAN_I" in
    yes) printf 'yes\n'; return 0 ;;
    no) printf 'no\n'; return 1 ;;
    error) printf 'forbidden\n' >&2; return 2 ;;
  esac
}
STUB_CAN_I=yes
can_i_probe get nodes
can_i_matches yes
STUB_CAN_I=no
can_i_probe get nodes
can_i_matches no
STUB_CAN_I=error
can_i_probe get nodes
if can_i_matches no; then
  echo 'FAIL: can-i accepted a kubectl error as an expected denial' >&2
  exit 1
fi
unset -f kubectl

expect_refusal() {
  label="$1"
  shift
  : >"$WORK/calls"
  if env PATH="$STUBS:$PATH" STUB_LOG="$WORK/calls" "$@" "$ROOT/scripts/console-e2e-smoke.sh" >"$WORK/$label.out" 2>&1; then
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
expect_refusal existing-sandbox env CONSOLE_E2E_DISPOSABLE=1 STUB_SANDBOX_STATUS=0
expect_refusal existing-namespace env KUBECONFIG=/tmp/user-kubeconfig CONSOLE_E2E_DISPOSABLE=1 STUB_NAMESPACE_EXISTS=1

grep -q 'set CONSOLE_E2E_DISPOSABLE=1' "$WORK/no-opt-in.out"
grep -q 'not kind-console-runtime-e2e' "$WORK/wrong-context.out"
grep -q 'namespace sandbox already exists' "$WORK/existing-sandbox.out"
grep -q 'namespace agents already exists' "$WORK/existing-namespace.out"
echo 'console-e2e-context.test.sh: safe refusals verified'
