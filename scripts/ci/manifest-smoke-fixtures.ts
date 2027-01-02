import { sandboxJobCanaryFinalizer } from "../../deploy/policies/sandbox-job-fixtures.ts";

type Probe = readonly [
  account: string,
  verb: string,
  resource: string,
  namespace: string,
  expected: "yes" | "no",
  subresource?: string,
];

export const permissionProbes: readonly Probe[] = [
  ["agents:deployer", "patch", "cronjobs", "agents", "yes"],
  ["agents:deployer", "patch", "statefulsets", "work", "yes"],
  ["agents:deployer", "watch", "statefulsets", "work", "yes"],
  [
    "agents:deployer",
    "patch",
    "configmap/work-docker-desktop-endpoint",
    "work",
    "yes",
  ],
  ["agents:deployer", "patch", "configmap/work-desktop-vm-cli", "work", "yes"],
  ["agents:deployer", "patch", "configmap/unrelated-work-config", "work", "no"],
  ["agents:deployer", "get", "secrets", "work", "no"],
  ["agents:deployer", "create", "secrets", "agents", "no"],
  ["agents:deployer", "escalate", "roles", "sandbox", "no"],
  ["agents:deployer", "patch", "rolebindings", "sandbox", "yes"],
  ["agents:deployer", "patch", "externalsecrets", "agents", "yes"],
  ["agents:deployer", "create", "namespaces", "", "yes"],
  ["agents:console", "list", "nodes", "", "yes"],
  ["agents:console", "watch", "nodes", "", "yes"],
  ["agents:console", "list", "pods", "", "yes"],
  ["agents:console", "watch", "pods", "", "yes"],
  ["agents:console", "list", "services", "", "yes"],
  ["agents:console", "watch", "services", "", "yes"],
  ["agents:console", "list", "ingresses.networking.k8s.io", "", "yes"],
  ["agents:console", "watch", "ingresses.networking.k8s.io", "", "yes"],
  ["agents:console", "list", "namespaces", "", "yes"],
  ["agents:console", "watch", "namespaces", "", "yes"],
  ["agents:console", "list", "events", "", "yes"],
  ["agents:console", "watch", "events", "", "yes"],
  ["agents:console", "list", "deployments.apps", "", "yes"],
  ["agents:console", "watch", "deployments.apps", "", "yes"],
  ["agents:console", "list", "replicasets.apps", "", "yes"],
  ["agents:console", "watch", "replicasets.apps", "", "yes"],
  ["agents:console", "get", "nodes", "", "no"],
  ["agents:console", "get", "pods", "", "no"],
  ["agents:console", "get", "services", "", "no"],
  ["agents:console", "get", "ingresses.networking.k8s.io", "", "no"],
  ["agents:console", "get", "namespaces", "", "no"],
  ["agents:console", "get", "events", "", "no"],
  ["agents:console", "get", "deployments.apps", "", "no"],
  ["agents:console", "get", "replicasets.apps", "", "no"],
  ["agents:console", "list", "secrets", "agents", "no"],
  ["agents:console", "list", "configmaps", "agents", "no"],
  ["agents:console", "list", "events.events.k8s.io", "", "no"],
  ["agents:console", "get", "pods", "agents", "yes", "log"],
  ["agents:console", "list", "pods", "agents", "no", "log"],
  ["agents:console", "watch", "pods", "agents", "no", "log"],
  ["agents:console", "create", "pods", "agents", "no", "log"],
  ["agents:console", "patch", "pods", "agents", "no", "log"],
  ["agents:console", "delete", "pods", "agents", "no", "log"],
  ["agents:console", "get", "pods", "agents", "no", "exec"],
  ["agents:console", "get", "nodes", "", "no", "proxy"],
  ["agents:console", "create", "deployments.apps", "agents", "no"],
  ["agents:console", "patch", "services", "agents", "no"],
  ["agents:console", "create", "jobs", "sandbox", "no"],
  ["agents:console", "list", "roles.rbac.authorization.k8s.io", "agents", "no"],
  ["agents:hermes", "get", "nodes", "", "yes"],
  ["agents:hermes", "create", "pods", "agents", "no"],
  ["agents:t3code-readonly", "list", "pods", "", "yes"],
  ["agents:t3code-readonly", "create", "pods", "agents", "no"],
  ["agents:kube-state-metrics", "list", "deployments", "", "yes"],
  ["agents:victoriametrics", "get", "nodes", "", "yes", "metrics"],
  ["agents:victoriametrics", "get", "nodes", "", "no", "proxy"],
  ["agents:t3code-readonly", "list", "configmaps", "", "no"],
];

export const canaryProbes: readonly Probe[] = [
  ["sandbox:manifest-smoke-canary", "get", "pods", "sandbox", "yes"],
  ["sandbox:manifest-smoke-canary", "list", "pods", "sandbox", "yes"],
  ["sandbox:manifest-smoke-canary", "create", "secrets", "sandbox", "no"],
  ["sandbox:manifest-smoke-canary", "delete", "pods", "sandbox", "no"],
];

export const canaryYaml = `
apiVersion: v1
kind: ServiceAccount
metadata:
  name: manifest-smoke-canary
  namespace: sandbox
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: manifest-smoke-canary
  namespace: sandbox
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: manifest-smoke-canary
  namespace: sandbox
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: manifest-smoke-canary
subjects:
  - kind: ServiceAccount
    name: manifest-smoke-canary
    namespace: sandbox
---
# Operator-only Job: proves the ServiceAccount resolves, the token is
# projected, and a container actually runs and exits 0 in sandbox (PSA
# restricted, default-deny ingress netpol).
apiVersion: batch/v1
kind: Job
metadata:
  finalizers:
    - ${sandboxJobCanaryFinalizer}
  labels:
    app: manifest-smoke-canary
  name: manifest-smoke-canary
  namespace: sandbox
spec:
  backoffLimit: 0
  template:
    metadata:
      labels:
        app: manifest-smoke-canary
    spec:
      serviceAccountName: manifest-smoke-canary
      automountServiceAccountToken: true
      restartPolicy: Never
      securityContext:
        runAsNonRoot: true
        runAsUser: 65534
        seccompProfile: { type: RuntimeDefault }
      containers:
        - name: canary
          image: busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
          command:
            - sh
            - -c
            - "test -s /var/run/secrets/kubernetes.io/serviceaccount/namespace && echo smoke-canary-token-mounted"
          resources:
            requests: { cpu: 10m, memory: 16Mi }
          securityContext:
            allowPrivilegeEscalation: false
            capabilities: { drop: ["ALL"] }
            readOnlyRootFilesystem: true
`;
