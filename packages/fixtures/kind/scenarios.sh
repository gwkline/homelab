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

scenario() {
  echo "==> $1"
  scenario_started=$(date +%s)
}

scenario_done() {
  echo "  duration: $(($(date +%s) - scenario_started))s"
}

KUBE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/console-e2e-kube.XXXXXX")"
KUBECONFIG="${KUBE_DIR}/config"
export KUBECONFIG
cleanup() {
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
kubectl apply -f packages/fixtures/kind/seed/pods.yaml
kubectl apply -f packages/fixtures/kind/seed/rbac-denied.yaml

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

scenario "crashloop: the API server reports it, not a label"
kubectl wait -n "${NS_SANDBOX}" pod/crashy --timeout="${WAIT}s" \
  --for='jsonpath={.status.containerStatuses[?(@.name=="main")].state.waiting.reason}=CrashLoopBackOff' ||
  fail "timed out or failed waiting for: crashy waits in CrashLoopBackOff"
pass "crashy waits in CrashLoopBackOff"
scenario_done

scenario "healthy: the catalog's pods reach their states"
wait_for "console is Running" agents console "{.status.phase}" Running
wait_for "knowledge-retrieval is Running" agents knowledge-retrieval "{.status.phase}" Running
wait_for "worker-x is Running" sandbox worker-x "{.status.phase}" Running
wait_for "done-job has Succeeded" sandbox done-job "{.status.phase}" Succeeded
wait_for "builder pods are Running" sandbox builder-7 "{.status.phase}" Running
scenario_done

scenario "api-denied: the console-denied identity is refused"
denied="$(kubectl auth can-i list pods -n "${NS_SANDBOX}" \
  --as="system:serviceaccount:${NS_SANDBOX}:console-denied" 2>&1 || true)"
echo "  can-i list pods as console-denied -> ${denied} (expect no)"
[ "${denied}" = "no" ] || fail "console-denied can list pods (expected refusal)"
scenario_done

if [ "${KEEP}" = "1" ]; then
  echo "==> node-down skipped (CONSOLE_E2E_KEEP=1)"
else
  scenario "node-down: one worker stops answering"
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
  scenario_done
fi

echo "PASS: every seeded scenario is observable in the cluster"
