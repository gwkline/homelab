#!/bin/sh
# Panel e2e against a real Kubernetes API (docs/panel-e2e.md). Runs the panel
# as its production ServiceAccount and RBAC in the kind cluster panel-e2e
# (created if missing), then drives /api/state, /api/cluster, /api/cronjobs
# and /api/jobs through a port-forward.
#
# kubectl only ever sees a private kubeconfig exported from kind, and nothing
# runs until its context is kind-panel-e2e: the caller's current context is
# never read or changed.
#
# Usage:
#   ./scripts/panel-e2e-smoke.sh
#   PANEL_E2E_KEEP=1 ./scripts/panel-e2e-smoke.sh   # keep fixtures + cluster
set -eu

NS_SANDBOX=sandbox
NS_AGENTS=agents
PANEL_POD=panel-e2e
CONSOLE_POD=console-e2e
CONSOLE_WATCH_POD=console-e2e-watch-fixture
AUTH_SECRET=panel-e2e-auth
CONSOLE_AUTH_SECRET=console-e2e-auth
SEED_JOB=panel-e2e-seed
SEED_CRONJOB=panel-e2e-seed-cronjob
PF_PORT="${PANEL_E2E_PORT:-3933}"
PANEL_IMG="${PANEL_E2E_PANEL_IMAGE:-panel-e2e:local}"
RUNNER_IMG="${PANEL_E2E_RUNNER_IMAGE:-panel-e2e-runner:local}"
CONSOLE_IMG="${PANEL_E2E_CONSOLE_IMAGE:-console-e2e:local}"
RUNNER_DOCKERFILE=apps/panel/tests/integration/runner.Dockerfile
RUNNER_DIR=apps/panel/tests/integration
WAIT="${PANEL_E2E_TIMEOUT:-600}"
AS_PANEL="system:serviceaccount:${NS_AGENTS}:panel"

cd "$(dirname "$0")/.."

KIND_CLUSTER=panel-e2e
KIND_CONTEXT="kind-${KIND_CLUSTER}"
KIND_CREATED=""
# Set once kubectl is proven to point at the kind cluster. Cleanup and
# diagnostics run no kubectl before that.
ON_KIND=""
PF_PID=""
CONSOLE_PF_PID=""
WATCH_TEST_PID=""
CONSOLE_OWNED=""
# Empty until kind writes it, so a stray kubectl call fails rather than
# reaching whatever cluster the caller's kubeconfig points at.
KUBE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/panel-e2e-kube.XXXXXX")"
KUBECONFIG="${KUBE_DIR}/config"
export KUBECONFIG

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

# can <verb> <resource> <expected yes|no> [namespace, or * for all] — one
# impersonated RBAC probe as the panel's ServiceAccount.
can() {
  can_ns="${4:-$NS_SANDBOX}"
  if [ "$can_ns" = "*" ]; then
    if can_got="$(kubectl auth can-i "$1" "$2" --all-namespaces --as="$AS_PANEL" 2>&1)"; then
      can_status=0
    else
      can_status=$?
    fi
  else
    if can_got="$(kubectl auth can-i "$1" "$2" -n "$can_ns" --as="$AS_PANEL" 2>&1)"; then
      can_status=0
    else
      can_status=$?
    fi
  fi
  printf '  can-i %-8s %-13s (%s) -> %s (status %s; expect %s)\n' "$1" "$2" "$can_ns" "$can_got" "$can_status" "$3"
  if [ "$3" = yes ]; then
    [ "$can_got" = yes ] && [ "$can_status" -eq 0 ] || CAN_FAIL=1
  else
    [ "$can_got" = no ] && [ "$can_status" -eq 1 ] || CAN_FAIL=1
  fi
}

# What the routes need from deploy/panel/base/rbac.yaml and
# cluster-reader.yaml is granted, and the deliberate denials (no CronJob
# create, no Job watch, no single-object node reads, no secrets) hold.
rbac_checks() {
  CAN_FAIL=0
  can create jobs yes
  can list jobs yes
  can delete jobs yes
  can watch jobs no
  can get cronjobs yes
  can list cronjobs yes
  can patch cronjobs yes
  can create cronjobs no
  can list secrets no
  can get services yes "$NS_AGENTS"
  can get ingresses.networking.k8s.io/panel yes "$NS_AGENTS"
  can list ingresses.networking.k8s.io no "$NS_AGENTS"
  can list nodes yes "*"
  can list pods yes "*"
  can get nodes no "*"
  [ "$CAN_FAIL" -eq 0 ]
}

# On failure: panel pod state/logs, RBAC probes, and sandbox events —
# everything needed without re-running the flow.
dump_diagnostics() {
  echo "----- panel pod (agents/panel-e2e) -----" >&2
  kubectl describe pod "$PANEL_POD" -n "$NS_AGENTS" >&2 || true
  kubectl logs "$PANEL_POD" -n "$NS_AGENTS" --tail=-1 >&2 || true
  echo "----- RBAC as ${AS_PANEL} -----" >&2
  rbac_checks >&2 || true
  echo "----- sandbox jobs + events -----" >&2
  kubectl get jobs -n "$NS_SANDBOX" -o wide >&2 || true
  kubectl get events -n "$NS_SANDBOX" --sort-by=.lastTimestamp 2>/dev/null | tail -n 20 >&2 || true
}

cleanup() {
  rc=$?
  if [ -n "$PF_PID" ]; then
    kill "$PF_PID" 2>/dev/null || true
  fi
  if [ -n "$CONSOLE_PF_PID" ]; then
    kill "$CONSOLE_PF_PID" 2>/dev/null || true
  fi
  if [ -n "$WATCH_TEST_PID" ]; then
    kill "$WATCH_TEST_PID" 2>/dev/null || true
  fi
  if [ -n "$ON_KIND" ] && [ "$rc" -ne 0 ]; then
    dump_diagnostics
  fi
  if [ "${PANEL_E2E_KEEP:-0}" = "1" ]; then
    echo "==> PANEL_E2E_KEEP=1 — kept fixtures and kind cluster ${KIND_CLUSTER}"
    echo "    KUBECONFIG=${KUBECONFIG} kubectl get pods -A"
    return
  fi
  if [ -n "$ON_KIND" ]; then
    # In a cluster this run found running, delete only what it created.
    kubectl delete pod "$PANEL_POD" -n "$NS_AGENTS" --ignore-not-found >/dev/null 2>&1 || true
    kubectl delete secret "$AUTH_SECRET" -n "$NS_AGENTS" --ignore-not-found >/dev/null 2>&1 || true
    kubectl delete job "$SEED_JOB" -n "$NS_SANDBOX" --ignore-not-found >/dev/null 2>&1 || true
    kubectl delete cronjob "$SEED_CRONJOB" -n "$NS_SANDBOX" --ignore-not-found >/dev/null 2>&1 || true
    if [ -n "$CONSOLE_OWNED" ]; then
      kubectl delete pod "$CONSOLE_POD" -n "$NS_AGENTS" --ignore-not-found >/dev/null 2>&1 || true
      kubectl delete pod "$CONSOLE_WATCH_POD" -n "$NS_AGENTS" --ignore-not-found >/dev/null 2>&1 || true
      kubectl delete clusterrolebinding/console-reader clusterrole/console-reader --ignore-not-found >/dev/null 2>&1 || true
      kubectl delete serviceaccount console -n "$NS_AGENTS" --ignore-not-found >/dev/null 2>&1 || true
      kubectl delete secret "$CONSOLE_AUTH_SECRET" -n "$NS_AGENTS" --ignore-not-found >/dev/null 2>&1 || true
    fi
  fi
  if [ -n "$KIND_CREATED" ]; then
    echo "==> deleting kind cluster ${KIND_CLUSTER}"
    kind delete cluster --name "$KIND_CLUSTER" >/dev/null 2>&1 || true
  fi
  rm -rf "$KUBE_DIR"
}
trap cleanup EXIT INT TERM

echo "==> [1/7] preconditions"
for tool in docker kind kubectl node curl; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool not found"
done
[ -f "$RUNNER_DOCKERFILE" ] || fail "$RUNNER_DOCKERFILE missing"

echo "==> [2/7] building images (panel backend + fixture runner)"
docker build -f apps/panel/Dockerfile -t "$PANEL_IMG" . ||
  fail "panel image build failed"
docker build -f "$RUNNER_DOCKERFILE" -t "$RUNNER_IMG" "$RUNNER_DIR" ||
  fail "runner image build failed"
docker build -f apps/console/Dockerfile -t "$CONSOLE_IMG" . ||
  fail "console image build failed"

echo "==> [3/7] kind cluster ${KIND_CLUSTER}"
if kind get clusters 2>/dev/null | grep -qx "$KIND_CLUSTER"; then
  echo "  reusing existing kind cluster ${KIND_CLUSTER}"
else
  kind create cluster --name "$KIND_CLUSTER" --wait 180s >/dev/null 2>&1 ||
    fail "kind create cluster failed"
  KIND_CREATED=1
fi
kind export kubeconfig --name "$KIND_CLUSTER" --kubeconfig "$KUBECONFIG" >/dev/null 2>&1 ||
  fail "kind export kubeconfig failed"
context="$(kubectl config current-context 2>/dev/null || true)"
[ "$context" = "$KIND_CONTEXT" ] ||
  fail "kubectl context is '${context}', not ${KIND_CONTEXT}; refusing to run"
server="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || true)"
case "$server" in
  https://127.0.0.1:* | https://localhost:* | https://\[::1\]:*) ;;
  *) fail "Kind API server '${server}' is not loopback; refusing to run" ;;
esac
ON_KIND=1
echo "  ok: kubectl pinned to ${KIND_CONTEXT} (${KUBECONFIG})"
kind load docker-image "$PANEL_IMG" "$RUNNER_IMG" "$CONSOLE_IMG" --name "$KIND_CLUSTER" ||
  fail "kind load docker-image failed"

echo "==> [4/7] namespaces, the panel's RBAC from deploy/panel/base, seeded sandbox fixtures"
kubectl create namespace "$NS_AGENTS" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl create namespace "$NS_SANDBOX" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
# The shipped manifests, so the probes below test what production runs.
kubectl apply -f deploy/panel/base/rbac.yaml -f deploy/panel/base/cluster-reader.yaml >/dev/null

if rbac_checks; then
  echo "  ok: panel RBAC from deploy/panel/base grants what the routes need (secrets denied)"
else
  fail "panel RBAC probes failed (see output above)"
fi

# Stand-ins for the live sandbox state the panel reads in production: one
# CronJob (suspended, so it never fires) and one completed Job.
kubectl apply -f - >/dev/null <<EOF
apiVersion: batch/v1
kind: CronJob
metadata:
  labels:
    app: ${SEED_CRONJOB}
  name: ${SEED_CRONJOB}
  namespace: ${NS_SANDBOX}
spec:
  schedule: "0 9 * * *"
  suspend: true
  jobTemplate:
    spec:
      template:
        spec:
          automountServiceAccountToken: false
          containers:
            - command: ["/bin/sh", "-c", "true"]
              image: ${RUNNER_IMG}
              name: noop
          restartPolicy: Never
---
apiVersion: batch/v1
kind: Job
metadata:
  labels:
    app: ${SEED_JOB}
  name: ${SEED_JOB}
  namespace: ${NS_SANDBOX}
spec:
  backoffLimit: 1
  template:
    spec:
      automountServiceAccountToken: false
      containers:
        - command: ["/bin/sh", "-c", "echo seeded"]
          image: ${RUNNER_IMG}
          name: seed
      restartPolicy: Never
EOF
kubectl wait --for=condition=complete "job/${SEED_JOB}" -n "$NS_SANDBOX" --timeout=180s >/dev/null ||
  fail "seed Job ${SEED_JOB} did not complete (is ${RUNNER_IMG} loaded in the cluster?)"
echo "  ok: seeded CronJob ${SEED_CRONJOB} + completed Job ${SEED_JOB}"

echo "==> [5/7] deploying panel with its real ServiceAccount + cluster CA"
kubectl delete pod "$PANEL_POD" -n "$NS_AGENTS" --ignore-not-found >/dev/null
# A one-run machine caller, shaped like Secret panel-auth.
PANEL_E2E_TOKEN="$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"
kubectl create secret generic "$AUTH_SECRET" -n "$NS_AGENTS" \
  --from-literal=tokens="e2e=${PANEL_E2E_TOKEN}" --from-literal=users= \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  labels:
    app: ${PANEL_POD}
  name: ${PANEL_POD}
  namespace: ${NS_AGENTS}
spec:
  # The identity under test — identical to deploy/panel/base/deployment.yaml.
  serviceAccountName: panel
  automountServiceAccountToken: true
  securityContext:
    seccompProfile:
      type: RuntimeDefault
  containers:
    - env:
        - name: PORT
          value: "3000"
        - name: PANEL_AUTH_DIR
          value: /secrets-panel-auth
      image: ${PANEL_IMG}
      name: panel
      ports:
        - containerPort: 3000
          name: http
      readinessProbe:
        httpGet:
          path: /
          port: http
        periodSeconds: 2
        failureThreshold: 30
      resources:
        requests:
          cpu: 50m
          memory: 128Mi
        limits:
          memory: 512Mi
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
      volumeMounts:
        - name: panel-auth
          mountPath: /secrets-panel-auth
          readOnly: true
  volumes:
    - name: panel-auth
      secret:
        secretName: ${AUTH_SECRET}
EOF
pod_sa="$(kubectl get pod "$PANEL_POD" -n "$NS_AGENTS" -o jsonpath='{.spec.serviceAccountName}')"
[ "$pod_sa" = "panel" ] ||
  fail "panel pod runs as ServiceAccount '${pod_sa}' (want panel)"
kubectl wait --for=condition=ready "pod/${PANEL_POD}" -n "$NS_AGENTS" --timeout=300s >/dev/null ||
  fail "panel pod did not become ready"
echo "  ok: panel pod Ready as ServiceAccount panel (token + cluster CA mounted)"

echo "==> [6/7] driving the real HTTP API through a port-forward (max ${WAIT}s)"
kubectl port-forward "pod/${PANEL_POD}" "${PF_PORT}:3000" -n "$NS_AGENTS" >/dev/null 2>&1 &
PF_PID=$!
i=0
until curl -sf "http://127.0.0.1:${PF_PORT}/" >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -lt 60 ] || fail "panel did not answer on 127.0.0.1:${PF_PORT}"
  sleep 1
done

# The driver runs under the whole-run budget: a wedged port-forward or
# apiserver turns into a clean timeout (exit 124 -> set -e -> diagnostics)
# instead of a stuck CI job. Hosts without coreutils timeout run unbudgeted.
export PANEL_E2E_URL="http://127.0.0.1:${PF_PORT}"
export PANEL_E2E_NS="$NS_SANDBOX"
export PANEL_E2E_SEED_JOB="$SEED_JOB"
export PANEL_E2E_CRONJOB="$SEED_CRONJOB"
export PANEL_E2E_TOKEN
if command -v timeout >/dev/null 2>&1; then
  timeout "$WAIT" node --test apps/panel/tests/integration/panel-e2e.test.mjs
else
  node --test apps/panel/tests/integration/panel-e2e.test.mjs
fi

echo "==> [7/7] sandbox state after the run"
kubectl get jobs,cronjobs -n "$NS_SANDBOX" -o wide

echo "PASS: panel proven end to end through the real Kubernetes API"
echo "  - panel pod ran as ServiceAccount panel with the mounted cluster CA (in-cluster loadConfig path)"
echo "  - GET /api/state returned seeded Job ${SEED_JOB} + CronJob ${SEED_CRONJOB}; RBAC probes matched deploy/panel/base"
echo "  - GET /api/cluster listed nodes and pods cluster-wide"
echo "  - PATCH /api/cronjobs and DELETE /api/jobs changed the live objects with a bearer token, and refused without one"
echo "  - POST /api/jobs is gone: 404, nothing created"

echo "==> [8/9] deploying Console beside Panel with production read-only RBAC"
for owned in \
  "pod/${CONSOLE_POD} -n ${NS_AGENTS}" \
  "pod/${CONSOLE_WATCH_POD} -n ${NS_AGENTS}" \
  "secret/${CONSOLE_AUTH_SECRET} -n ${NS_AGENTS}" \
  "serviceaccount/console -n ${NS_AGENTS}" \
  "clusterrole/console-reader" \
  "clusterrolebinding/console-reader"; do
  # These test names must be free so cleanup can remove only objects this run creates.
  # shellcheck disable=SC2086 # owned is this script's fixed kubectl argument list
  if kubectl get $owned >/dev/null 2>&1; then
    fail "Console smoke object already exists (${owned}); use a clean disposable ${KIND_CONTEXT} cluster"
  fi
done
CONSOLE_OWNED=1
kubectl apply -f deploy/console/base/rbac.yaml >/dev/null
CONSOLE_E2E_LOGIN=trial@example.invalid
kubectl create secret generic "$CONSOLE_AUTH_SECRET" -n "$NS_AGENTS" \
  --from-literal=users="trial=${CONSOLE_E2E_LOGIN}" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null
CONSOLE_POD_MANIFEST="${KUBE_DIR}/console-pod.yaml"
cat >"$CONSOLE_POD_MANIFEST" <<EOF
apiVersion: v1
kind: Pod
metadata:
  labels:
    app: ${CONSOLE_POD}
  name: ${CONSOLE_POD}
  namespace: ${NS_AGENTS}
spec:
  serviceAccountName: console
  automountServiceAccountToken: true
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - env:
        - name: CONSOLE_PORT
          value: "8788"
        - name: CONSOLE_AUTH_DIR
          value: /secrets-console-auth
        - name: CONSOLE_TRUST_TAILNET_LOGIN
          value: "true"
        - name: NODE_EXTRA_CA_CERTS
          value: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
        # Kind has no VictoriaMetrics service. Its outage path is part of
        # this read-only smoke; no metrics values or proxy policy are claimed.
        - name: VICTORIA_METRICS_BASE
          value: http://127.0.0.1:1
      image: ${CONSOLE_IMG}
      imagePullPolicy: Never
      name: console
      ports:
        - containerPort: 8788
          name: http
      readinessProbe:
        httpGet:
          path: /readyz
          port: http
        periodSeconds: 2
        failureThreshold: 30
      livenessProbe:
        httpGet:
          path: /healthz
          port: http
        periodSeconds: 2
      resources:
        requests:
          cpu: 50m
          memory: 128Mi
        limits:
          memory: 512Mi
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
        readOnlyRootFilesystem: true
      volumeMounts:
        - name: console-auth
          mountPath: /secrets-console-auth
          readOnly: true
  volumes:
    - name: console-auth
      secret:
        secretName: ${CONSOLE_AUTH_SECRET}
        items:
          - key: users
            path: users
EOF
deploy_console() {
  kubectl apply -f "$CONSOLE_POD_MANIFEST" >/dev/null
  kubectl wait --for=condition=ready "pod/${CONSOLE_POD}" -n "$NS_AGENTS" --timeout=300s >/dev/null ||
    fail "console pod did not become ready (Kubernetes watch/readiness failed)"
}
deploy_console

can_console() {
  expected="$1"
  shift
  if got="$(kubectl auth can-i "$@" --as="system:serviceaccount:${NS_AGENTS}:console" 2>&1)"; then
    status=0
  else
    status=$?
  fi
  printf '  console can-i %-28s -> %s (status %s; expect %s)\n' "$*" "$got" "$status" "$expected"
  if [ "$expected" = yes ]; then
    [ "$got" = yes ] && [ "$status" -eq 0 ] || CONSOLE_CAN_FAIL=1
  else
    [ "$got" = no ] && [ "$status" -eq 1 ] || CONSOLE_CAN_FAIL=1
  fi
}
CONSOLE_CAN_FAIL=0
can_console yes list nodes --all-namespaces
can_console yes watch nodes --all-namespaces
can_console yes list pods --all-namespaces
can_console yes watch pods --all-namespaces
can_console no get nodes --all-namespaces
can_console no list secrets --all-namespaces
can_console no create jobs -n "$NS_SANDBOX"
[ "$CONSOLE_CAN_FAIL" -eq 0 ] || fail "console RBAC differs from deploy/console/base/rbac.yaml"

CONSOLE_PF_PORT="${CONSOLE_E2E_PORT:-3934}"
kubectl port-forward "pod/${CONSOLE_POD}" "${CONSOLE_PF_PORT}:8788" -n "$NS_AGENTS" >/dev/null 2>&1 &
CONSOLE_PF_PID=$!
CONSOLE_E2E_URL="http://127.0.0.1:${CONSOLE_PF_PORT}"
CONSOLE_E2E_FIXTURE_IMAGE="$CONSOLE_IMG"
export CONSOLE_E2E_URL CONSOLE_E2E_LOGIN CONSOLE_E2E_FIXTURE_IMAGE
# shellcheck disable=SC2016 # The quoted script is JavaScript with template interpolation.
node --input-type=module -e '
  const deadline = Date.now() + 60000;
  const url = process.argv[1];
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/readyz`);
      if (response.ok && (await response.text()).startsWith("ok machines=")) process.exit(0);
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  process.exit(1);
' "$CONSOLE_E2E_URL" || fail "Console port-forward did not return a live machine fold"

echo "  ok: Console has live node and pod watches with metrics unreachable by design"
PANEL_STATE() {
  curl -fsS -H "Authorization: Bearer ${PANEL_E2E_TOKEN}" \
    "${PANEL_E2E_URL}/api/state" -o "${KUBE_DIR}/panel-state.json" || return 1
  node -e 'const fs = require("node:fs"); const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); if (!Array.isArray(j.jobs)) process.exit(1);' \
    "${KUBE_DIR}/panel-state.json"
}
require_panel_state() {
  label="$1"
  if ! PANEL_STATE >/dev/null; then
    fail "Panel /api/state failed ${label}"
  fi
  printf '  panel API %s: ok\n' "$label"
}
PANEL_WRITE_SMOKE() {
  for suspended in false true; do
    if ! curl -fsS -X PATCH \
      -H "Authorization: Bearer ${PANEL_E2E_TOKEN}" \
      -H "Content-Type: application/json" \
      --data "{\"suspended\":${suspended}}" \
      "${PANEL_E2E_URL}/api/cronjobs/${SEED_CRONJOB}" >/dev/null; then
      return 1
    fi
    observed="$(kubectl get cronjob "$SEED_CRONJOB" -n "$NS_SANDBOX" -o jsonpath='{.spec.suspend}')" || return 1
    [ "$observed" = "$suspended" ] || return 1
  done
}
require_panel_state "with Console beside it"

(cd apps/console && npx playwright test --config e2e/coexistence/playwright.config.ts) ||
  fail "Console browser coexistence checks failed"

echo "==> restarting Console while Panel remains available"
kubectl delete pod "$CONSOLE_POD" -n "$NS_AGENTS" --wait=true >/dev/null
require_panel_state "while Console is down for restart"
PANEL_WRITE_SMOKE || fail "Panel cronjob writes failed while Console was down"
echo "  panel cronjob writes while Console is down: ok"
deploy_console
kill "$CONSOLE_PF_PID" 2>/dev/null || true
wait "$CONSOLE_PF_PID" 2>/dev/null || true
CONSOLE_PF_PID=""
kubectl port-forward "pod/${CONSOLE_POD}" "${CONSOLE_PF_PORT}:8788" -n "$NS_AGENTS" >/dev/null 2>&1 &
CONSOLE_PF_PID=$!
node --input-type=module -e '
  const deadline = Date.now() + 60000;
  const url = process.argv[1];
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/readyz`);
      if (response.ok && (await response.text()).startsWith("ok machines=")) process.exit(0);
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  process.exit(1);
' "$CONSOLE_E2E_URL" || fail "restarted Console port-forward did not return a live machine fold"
require_panel_state "after Console restart"

echo "==> verifying a fresh authenticated Console watch after restart"
CONSOLE_E2E_WATCH_NODE_NAME="$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}')"
[ -n "$CONSOLE_E2E_WATCH_NODE_NAME" ] || fail "Kind node name is unavailable"
CONSOLE_E2E_WATCH_READY_FILE="${KUBE_DIR}/console-watch-ready"
export CONSOLE_E2E_WATCH_NODE_NAME CONSOLE_E2E_WATCH_READY_FILE
rm -f "$CONSOLE_E2E_WATCH_READY_FILE"
(cd apps/console && CONSOLE_E2E_POST_RESTART=1 npx playwright test --config e2e/coexistence/playwright.config.ts) &
WATCH_TEST_PID=$!
watch_attempt=0
while [ "$watch_attempt" -lt 60 ] && [ ! -f "$CONSOLE_E2E_WATCH_READY_FILE" ]; do
  if ! kill -0 "$WATCH_TEST_PID" 2>/dev/null; then
    break
  fi
  sleep 1
  watch_attempt=$((watch_attempt + 1))
done
[ -f "$CONSOLE_E2E_WATCH_READY_FILE" ] || {
  wait "$WATCH_TEST_PID" || true
  fail "Console post-restart browser did not establish its pod watch"
}
cat <<EOF | kubectl apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata:
  name: ${CONSOLE_WATCH_POD}
  namespace: ${NS_AGENTS}
  labels:
    app: console-e2e-watch-fixture
spec:
  nodeName: ${CONSOLE_E2E_WATCH_NODE_NAME}
  automountServiceAccountToken: false
  containers:
    - name: fixture
      command: ["/bin/sh", "-c", "sleep 3600"]
      image: ${CONSOLE_E2E_FIXTURE_IMAGE}
      imagePullPolicy: Never
EOF
if ! wait "$WATCH_TEST_PID"; then
  fail "Console post-restart pod watch check failed"
fi
kubectl delete pod "$CONSOLE_WATCH_POD" -n "$NS_AGENTS" --wait=true >/dev/null

echo "==> removing Console test objects while Panel remains available"
kubectl delete pod "$CONSOLE_POD" -n "$NS_AGENTS" --wait=true >/dev/null
kubectl delete clusterrolebinding/console-reader clusterrole/console-reader >/dev/null
kubectl delete serviceaccount console -n "$NS_AGENTS" >/dev/null
kubectl delete secret "$CONSOLE_AUTH_SECRET" -n "$NS_AGENTS" >/dev/null
require_panel_state "after Console removal"
PANEL_WRITE_SMOKE || fail "Panel cronjob writes failed after Console removal"
echo "  panel cronjob writes after Console removal: ok"
kill "$CONSOLE_PF_PID" 2>/dev/null || true
CONSOLE_PF_PID=""
echo "PASS: Panel and Console coexisted on the disposable Kind API; Panel stayed available across Console restart/removal"
