export const namespace = "agents";
export const watchFixture = "console-e2e-watch-fixture";

interface ConsolePodOptions {
  readonly authSecret: string;
  readonly image: string;
  readonly pod: string;
}

export const consolePod = ({ authSecret, image, pod }: ConsolePodOptions) => `
apiVersion: v1
kind: Pod
metadata:
  name: ${pod}
  namespace: ${namespace}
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
      image: ${image}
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
        secretName: ${authSecret}
        items: [{key: users, path: users}]
`;

export const watchPod = (image: string, nodeName: string) => `
apiVersion: v1
kind: Pod
metadata:
  name: ${watchFixture}
  namespace: ${namespace}
spec:
  nodeName: ${JSON.stringify(nodeName)}
  automountServiceAccountToken: false
  containers:
    - name: fixture
      command: ["/bin/sh", "-c", "sleep 3600"]
      image: ${image}
      imagePullPolicy: Never
`;
