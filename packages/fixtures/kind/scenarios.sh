#!/bin/sh
# Console e2e seed verification (SP-17). The CI job brings up the kind
# cluster; this script seeds the fixture world's catalog into it, walks
# the K8S-side failure scenarios, and asserts each one's observable
# state the way the console will read it. The metrics-side scenarios
# (metrics-outage, disk-full) are VictoriaMetrics stories served by
# the fixture HTTP servers (SP-16), not by a kind cluster — this script
# does not fake them.
#
# kubectl only ever sees a private kubeconfig exported from kind, and
# nothing runs until its context is proven to be the named kind
# cluster: the caller's current context is never read or changed.
#
# Usage:
#   ./packages/fixtures/kind/scenarios.sh [cluster-name]
# KIND node-down stops one worker's container; on a throwaway CI
# cluster that is fine, locally use CONSOLE_E2E_KEEP=1 to skip it.
set -eu

KIND_CLUSTER="${1:-${CONSOLE_E2E_KIND:-console-e2e}}"
KIND_CONTEXT="kind-${KIND_CLUSTER}"
NS_SANDBOX=sandbox
WAIT="${CONSOLE_E2E_TIMEOUT:-300}"
KEEP="${CONSOLE_E2E_KEEP:-0}"

cd "$(dirname "$0")/../../.."

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

pass() {
  echo "  ok: $1"
}

KUBE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/console-e2e-kube.XXXXXX")"
KUBECONFIG="${KUBE_DIR}/config"
export KUBECONFIG
CRASH_WATCH_PID=""
stop_crash_watch() {
  [ -n "${CRASH_WATCH_PID}" ] || return 0
  kill "${CRASH_WATCH_PID}" 2>/dev/null || true
  wait "${CRASH_WATCH_PID}" 2>/dev/null || true
  CRASH_WATCH_PID=""
}
cleanup() {
  stop_crash_watch
  rm -rf "${KUBE_DIR}"
}
trap cleanup EXIT INT TERM

# The private kubeconfig exists only once kind writes it; a stray
# kubectl before that fails instead of reaching another cluster.
kind get kubeconfig --name "${KIND_CLUSTER}" > "${KUBECONFIG}" 2>/dev/null ||
  fail "no kind cluster named ${KIND_CLUSTER} — create one first"
[ "$(kubectl config current-context 2>/dev/null || true)" = "${KIND_CONTEXT}" ] ||
  fail "the exported kubeconfig does not point at ${KIND_CONTEXT}"

echo "==> regenerate the seed from the catalog (the drift guard)"
node --experimental-strip-types packages/fixtures/kind/gen-seed.mjs
git diff --quiet -- packages/fixtures/kind/seed/ ||
  fail "the committed seed does not match the catalog — regenerate and commit it"

echo "==> seed the catalog"
kubectl apply -f packages/fixtures/kind/seed/namespaces.yaml
# Replay from before seeding so even a waiting state that ends before the
# watch connects is observed.
CRASHY_PODS="/api/v1/namespaces/${NS_SANDBOX}/pods?fieldSelector=metadata.name%3Dcrashy"
CRASHY_SNAPSHOT="${KUBE_DIR}/crashy-list.json"
kubectl get --raw "${CRASHY_PODS}" > "${CRASHY_SNAPSHOT}" ||
  fail "could not list crashy before seeding"
CRASHY_VERSION="$(jq -er '.metadata.resourceVersion | select(type == "string" and length > 0)' \
  "${CRASHY_SNAPSHOT}")" ||
  fail "could not read the pre-seed resourceVersion for crashy"
kubectl apply -f packages/fixtures/kind/seed/pods.yaml
kubectl apply -f packages/fixtures/kind/seed/rbac-denied.yaml

echo "==> crashloop: the API server reports it, not a label"
crashy_backoff() {
  jq -ne 'first(inputs | '"$1"'
    | select(.metadata.name == "crashy")
    | .status.containerStatuses[]?
    | select(.name == "main" and .state.waiting.reason == "CrashLoopBackOff")
    | true)' > /dev/null
}
if ! crashy_backoff '.items[]' < "${CRASHY_SNAPSHOT}"; then
  CRASH_WATCH="${KUBE_DIR}/crashy-watch"
  mkfifo "${CRASH_WATCH}"
  CRASH_WATCH_URL="${CRASHY_PODS}&watch=true&resourceVersion=${CRASHY_VERSION}&timeoutSeconds=${WAIT}"
  kubectl get --request-timeout="${WAIT}s" --raw "${CRASH_WATCH_URL}" > "${CRASH_WATCH}" &
  CRASH_WATCH_PID=$!
  if ! crashy_backoff '
    if .type == "ERROR" then error(.object.message) else . end
    | select(.type == "ADDED" or .type == "MODIFIED")
    | .object
  ' < "${CRASH_WATCH}"; then
    fail "did not observe crashy in CrashLoopBackOff within ${WAIT}s"
  fi
  stop_crash_watch
fi
pass "crashy waits in CrashLoopBackOff"

# wait_for <description> <namespace> <pod> <jsonpath> <expected> — one
# pod's field, polled until it matches or the budget runs out. The
# jsonpath goes through kubectl's Go parser, which wants double-quoted
# string literals; every check here reads one named pod's own field,
# so no filter expressions at all.
wait_for() {
  desc="$1" ns="$2" pod="$3" jsonpath="$4" expected="$5"
  i=0
  got=""
  while [ "$i" -lt "${WAIT}" ]; do
    got="$(kubectl get pod "${pod}" -n "${ns}" -o "jsonpath=${jsonpath}" 2>/dev/null || true)"
    [ "${got}" = "${expected}" ] && { pass "${desc}"; return 0; }
    i=$((i + 5))
    sleep 5
  done
  fail "timed out waiting for: ${desc} (last: ${got:-none})"
}

echo "==> healthy: the catalog's pods reach their states"
wait_for "console is Running" agents console "{.status.phase}" Running
wait_for "knowledge-retrieval is Running" agents knowledge-retrieval "{.status.phase}" Running
wait_for "worker-x is Running" sandbox worker-x "{.status.phase}" Running
wait_for "done-job has Succeeded" sandbox done-job "{.status.phase}" Succeeded
wait_for "builder pods are Running" sandbox builder-7 "{.status.phase}" Running

echo "==> api-denied: the console-denied identity is refused"
denied="$(kubectl auth can-i list pods -n "${NS_SANDBOX}" \
  --as="system:serviceaccount:${NS_SANDBOX}:console-denied" 2>&1 || true)"
echo "  can-i list pods as console-denied -> ${denied} (expect no)"
[ "${denied}" = "no" ] || fail "console-denied can list pods (expected refusal)"

if [ "${KEEP}" = "1" ]; then
  echo "==> node-down skipped (CONSOLE_E2E_KEEP=1)"
else
  echo "==> node-down: one worker stops answering"
  # Kind nodes are containers on the host; stopping one is the honest
  # way a node goes NotReady — no patching Ready=False by hand.
  NODE="$(kubectl get nodes --no-headers -o custom-columns=NAME:.metadata.name | grep worker | head -n 1 || true)"
  [ -n "${NODE}" ] || fail "no worker node found to stop"
  docker stop "${NODE}" > /dev/null
  # A node whose kubelet stopped answering never passes through
  # Ready=False on the way down — the node-lifecycle controller marks
  # the condition Unknown, which kubectl renders as NotReady. The
  # honest assertion is what the column means: Ready is no longer
  # True.
  i=0
  ready=""
  while [ "$i" -lt "${WAIT}" ]; do
    ready="$(kubectl get node "${NODE}" -o \
      'jsonpath={.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || true)"
    [ -n "${ready}" ] && [ "${ready}" != "True" ] && { pass "${NODE} is NotReady (${ready})"; break; }
    i=$((i + 5))
    sleep 5
  done
  if [ -z "${ready}" ] || [ "${ready}" = "True" ]; then
    echo "  node state at failure:" >&2
    kubectl get node "${NODE}" -o wide >&2 2>&1 || true
    fail "timed out waiting for ${NODE} NotReady (last: ${ready:-none})"
  fi
fi

echo "PASS: every seeded scenario is observable in the cluster"
