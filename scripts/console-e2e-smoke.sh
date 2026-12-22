#!/usr/bin/env bash
# Console's production ServiceAccount, read-only RBAC, live watches, and browser
# behavior against a disposable Kind API (docs/console/panel-retirement.md).
set -Eeuo pipefail

on_error() {
  rc=$?
  printf 'ERROR: Console runtime smoke failed at line %s (status %s)\n' "${BASH_LINENO[0]:-$LINENO}" "$rc" >&2
  exit "$rc"
}
trap on_error ERR

NS=agents
CLUSTER=console-runtime-e2e
CONTEXT="kind-${CLUSTER}"
POD=console-runtime-e2e
FIXTURE=console-e2e-watch-fixture
IMAGE=console-e2e:local
PORT="${CONSOLE_E2E_PORT:-3934}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/console-e2e.XXXXXX")"
KUBECONFIG="${WORK}/config"
export KUBECONFIG
OWNED=
SANDBOX_OWNED=
PF_PID=

fail() { echo "FAIL: $1" >&2; exit 1; }
cleanup_cluster_resources() {
  if [ -n "$SANDBOX_OWNED" ]; then
    kubectl delete namespace sandbox --ignore-not-found --wait=true >/dev/null 2>&1 || true
  fi
  if [ -n "$OWNED" ]; then
    kubectl delete pod "$POD" "$FIXTURE" -n "$NS" --ignore-not-found --wait=true >/dev/null 2>&1 || true
    kubectl delete secret console-runtime-e2e-auth -n "$NS" --ignore-not-found >/dev/null 2>&1 || true
    kubectl delete clusterrolebinding/console-reader clusterrole/console-reader clusterrole/console-logs --ignore-not-found >/dev/null 2>&1 || true
    kubectl delete serviceaccount console -n "$NS" --ignore-not-found >/dev/null 2>&1 || true
    kubectl delete namespace "$NS" --ignore-not-found --wait=true >/dev/null 2>&1 || true
  fi
}
cleanup() {
  rc=$?
  [ -z "$PF_PID" ] || kill "$PF_PID" 2>/dev/null || true
  if [ "${CONSOLE_E2E_KIND_OWNS_CLEANUP:-0}" != "1" ]; then
    cleanup_cluster_resources
  fi
  rm -rf "$WORK"
  exit "$rc"
}
trap cleanup EXIT INT TERM
. scripts/lib/can-i.sh

[ "${CONSOLE_E2E_DISPOSABLE:-}" = "1" ] || fail "set CONSOLE_E2E_DISPOSABLE=1 only for a disposable Kind cluster"
for tool in docker kind kubectl node curl; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool not found"
done
kind get clusters 2>/dev/null | grep -qx "$CLUSTER" || fail "expected disposable Kind cluster ${CLUSTER}"
kind export kubeconfig --name "$CLUSTER" --kubeconfig "$KUBECONFIG" >/dev/null 2>&1 || fail "cannot export Kind kubeconfig"
context="$(kubectl config current-context 2>/dev/null || true)"
[ "$context" = "$CONTEXT" ] || fail "context is ${context}, not ${CONTEXT}"
server="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || true)"
case "$server" in https://127.0.0.1:*|https://localhost:*|https://\[::1\]:*) ;; *) fail "API server ${server} is not loopback" ;; esac
kubectl get namespace "$NS" >/dev/null 2>&1 && fail "namespace ${NS} already exists; refusing a non-disposable cluster"
kubectl get namespace sandbox >/dev/null 2>&1 && fail "namespace sandbox already exists; refusing a non-disposable cluster"
for object in clusterrole/console-logs serviceaccount/console clusterrole/console-reader clusterrolebinding/console-reader; do
  kubectl get "$object" -n "$NS" >/dev/null 2>&1 && fail "${object} already exists; refusing to overwrite it"
done

echo "==> build and load Console image"
docker build -f apps/console/Dockerfile -t "$IMAGE" .
echo "==> load Console image into disposable Kind cluster"
kind load docker-image "$IMAGE" --name "$CLUSTER"
echo "==> create isolated namespace and Console RBAC"
kubectl create namespace "$NS" >/dev/null
OWNED=1
kubectl create namespace sandbox >/dev/null
SANDBOX_OWNED=1
kubectl apply -f deploy/console/base/rbac.yaml >/dev/null
LOGIN=trial@example.invalid
kubectl create secret generic console-runtime-e2e-auth -n "$NS" \
  --from-literal=users="trial=${LOGIN}" >/dev/null

write_pod() {
  cat >"${WORK}/pod.yaml" <<EOF_POD
apiVersion: v1
kind: Pod
metadata:
  name: ${POD}
  namespace: ${NS}
  labels: {app: console}
spec:
  serviceAccountName: console
  automountServiceAccountToken: true
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: console
      image: ${IMAGE}
      imagePullPolicy: Never
      env:
        - {name: CONSOLE_PORT, value: "8788"}
        - {name: CONSOLE_AUTH_DIR, value: /secrets-console-auth}
        - {name: CONSOLE_TRUST_TAILNET_LOGIN, value: "true"}
        - {name: NODE_EXTRA_CA_CERTS, value: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt}
        - {name: VICTORIA_METRICS_BASE, value: http://127.0.0.1:1}
      ports: [{name: http, containerPort: 8788}]
      readinessProbe: {httpGet: {path: /readyz, port: http}, periodSeconds: 2, failureThreshold: 30}
      livenessProbe: {httpGet: {path: /healthz, port: http}, periodSeconds: 2}
      resources:
        requests: {cpu: 50m, memory: 128Mi}
        limits: {memory: 512Mi}
      securityContext:
        allowPrivilegeEscalation: false
        capabilities: {drop: [ALL]}
        readOnlyRootFilesystem: true
      volumeMounts: [{name: console-auth, mountPath: /secrets-console-auth, readOnly: true}]
  volumes:
    - name: console-auth
      secret:
        secretName: console-runtime-e2e-auth
        items: [{key: users, path: users}]
EOF_POD
  kubectl apply -f "${WORK}/pod.yaml" >/dev/null
  kubectl wait --for=condition=ready "pod/${POD}" -n "$NS" --timeout=300s >/dev/null || fail "Console did not become Ready"
}
write_pod

can() {
  verb="$1" resource="$2" expected="$3"
  shift 3
  can_i_probe "$verb" "$resource" "$@" "--as=system:serviceaccount:${NS}:console"
  can_i_matches "$expected" || fail "Console RBAC can-i ${verb} ${resource}: expected ${expected}, got ${CAN_I_GOT:-<empty>} (kubectl status ${CAN_I_STATUS})"
}
can_subresource() {
  verb="$1" resource="$2" subresource="$3" expected="$4"
  shift 4
  can_i_probe "$verb" "$resource" "$@" "--subresource=${subresource}" "--as=system:serviceaccount:${NS}:console"
  can_i_matches "$expected" || fail "Console RBAC can-i ${verb} ${resource}/${subresource}: expected ${expected}, got ${CAN_I_GOT:-<empty>} (kubectl status ${CAN_I_STATUS})"
}
can list nodes yes --all-namespaces
can watch nodes yes --all-namespaces
can list pods yes --all-namespaces
can watch pods yes --all-namespaces
can list services yes --all-namespaces
can watch services yes --all-namespaces
can list ingresses.networking.k8s.io yes --all-namespaces
can watch ingresses.networking.k8s.io yes --all-namespaces
can list namespaces yes
can watch namespaces yes
can list events yes --all-namespaces
can watch events yes --all-namespaces
can list deployments.apps yes --all-namespaces
can watch deployments.apps yes --all-namespaces
can list replicasets.apps yes --all-namespaces
can watch replicasets.apps yes --all-namespaces
can get nodes no --all-namespaces
can get pods no --all-namespaces
can get services no --all-namespaces
can get ingresses.networking.k8s.io no --all-namespaces
can get namespaces no
can get events no --all-namespaces
can get deployments.apps no --all-namespaces
can get replicasets.apps no --all-namespaces
can list secrets no --all-namespaces
can list configmaps no --all-namespaces
can list events.events.k8s.io no --all-namespaces
can_subresource get pods log yes -n "$NS"
can_subresource get pods log yes -n sandbox
can_subresource get pods log no -n photos
can_subresource get pods log no --all-namespaces
can_subresource create pods exec no -n sandbox
can_subresource get nodes proxy no
can create deployments.apps no --all-namespaces
can patch services no --all-namespaces
can create jobs no -n sandbox
can list roles.rbac.authorization.k8s.io no --all-namespaces

kubectl port-forward "pod/${POD}" "${PORT}:8788" -n "$NS" >"${WORK}/port-forward.log" 2>&1 &
PF_PID=$!
CONSOLE_E2E_URL="http://127.0.0.1:${PORT}"
CONSOLE_E2E_LOGIN="$LOGIN"
CONSOLE_E2E_FIXTURE_IMAGE="$IMAGE"
export CONSOLE_E2E_URL CONSOLE_E2E_LOGIN CONSOLE_E2E_FIXTURE_IMAGE
node --input-type=module -e '
const url=process.argv[1], deadline=Date.now()+60000;
while(Date.now()<deadline){try{const h=await fetch(`${url}/healthz`);const r=await fetch(`${url}/readyz`);if(h.ok&&r.ok&&(await r.text()).startsWith("ok machines="))process.exit(0)}catch{} await new Promise(r=>setTimeout(r,500))} process.exit(1)
' "$CONSOLE_E2E_URL" || fail "Console health/readiness failed"

(cd apps/console && npx playwright test --config e2e/runtime/playwright.config.ts) || fail "Console auth/browser smoke failed"

# Restart the pod and prove authenticated list/watch reconnect against the new
# process. The browser creates a marker after it has subscribed; only then is
# the fixture pod created, so this checks a live watch event rather than a list.
kubectl delete pod "$POD" -n "$NS" --wait=true >/dev/null
write_pod
kill "$PF_PID" 2>/dev/null || true
wait "$PF_PID" 2>/dev/null || true
kubectl port-forward "pod/${POD}" "${PORT}:8788" -n "$NS" >"${WORK}/port-forward.log" 2>&1 &
PF_PID=$!
node --input-type=module -e '
const url=process.argv[1], deadline=Date.now()+60000;
while(Date.now()<deadline){try{const r=await fetch(`${url}/readyz`);if(r.ok&&(await r.text()).startsWith("ok machines="))process.exit(0)}catch{} await new Promise(r=>setTimeout(r,500))} process.exit(1)
' "http://127.0.0.1:${PORT}" || fail "restarted Console did not become Ready"
CONSOLE_E2E_WATCH_NODE_NAME="$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}')"
[ -n "$CONSOLE_E2E_WATCH_NODE_NAME" ] || fail "Kind node name is missing"
CONSOLE_E2E_WATCH_READY_FILE="${WORK}/watch-ready"
export CONSOLE_E2E_WATCH_NODE_NAME CONSOLE_E2E_WATCH_READY_FILE
(cd apps/console && CONSOLE_E2E_POST_RESTART=1 npx playwright test --config e2e/runtime/playwright.config.ts) &
TEST_PID=$!
attempt=0
while [ "$attempt" -lt 60 ] && [ ! -f "$CONSOLE_E2E_WATCH_READY_FILE" ]; do
  kill -0 "$TEST_PID" 2>/dev/null || break
  sleep 1
  attempt=$((attempt + 1))
done
[ -f "$CONSOLE_E2E_WATCH_READY_FILE" ] || { wait "$TEST_PID" || true; fail "browser did not establish the restarted pod watch"; }
kubectl apply -f - >/dev/null <<EOF_FIXTURE
apiVersion: v1
kind: Pod
metadata:
  name: ${FIXTURE}
  namespace: ${NS}
spec:
  nodeName: ${CONSOLE_E2E_WATCH_NODE_NAME}
  automountServiceAccountToken: false
  containers:
    - name: fixture
      command: ["/bin/sh", "-c", "sleep 3600"]
      image: ${IMAGE}
      imagePullPolicy: Never
EOF_FIXTURE
wait "$TEST_PID" || fail "Console live pod watch failed"
echo "PASS: Console auth denials, read-only RBAC, health, live watch, restart and browser smoke"
