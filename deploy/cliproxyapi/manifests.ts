import {
  dnsEgress,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import { hubPort, hubTools } from "./clients.ts";
import {
  keyProviderConfig,
  keyProviderRefs,
  personalKeyProviders,
} from "./providers.ts";

const port = hubPort;
const store = { kind: "ClusterSecretStore", name: "onepassword" } as const;
// A blank access list disables authentication. Fail the template instead:
// External Secrets has no `fail`, so index past the end of an empty string.
const accessKey =
  '{{ if lt (len (.access | trim)) 32 }}{{ index "" 0 }}{{ end }}';
const config = `${accessKey}{{ if or (lt (len (.management | trim)) 32) (eq (.management | trim) (.access | trim)) }}{{ index "" 0 }}{{ end }}config-version: 8
server:
  host: "0.0.0.0"
  port: ${port}
management:
  allow-remote: true
  secret-key: {{ .management | trim | toJson }}
  disable-auto-update-panel: true
access:
  api-keys: [{{ .access | trim | toJson }}]
oauth:
  auth-dir: /state/auth
  providers:
    aistudio:
      ws-auth: true
routing:
  # Unprefixed model names only ever use a signed-in account.
  force-model-prefix: true
  strategy: round-robin
  session-affinity: true
  session-affinity-ttl: 1h
  retry:
    request-retry: 3
    max-retry-interval: 30
`;

// renovate: datasource=docker depName=eceasy/cli-proxy-api
const image =
  "docker.io/eceasy/cli-proxy-api:v8.2.0@sha256:00fd104c159bf7b83825dce2256a39121eecc407088df3819a332b92a86562db";
const hub = (
  name: string,
  keyProviders: Parameters<typeof keyProviderConfig>[0] = []
) => {
  const metadata = { name, namespace: "agents" };
  const selector = { app: name };
  const access = {
    remoteRef: { key: `${name}/access-key` },
    secretKey: "access",
  };

  return {
    "deployment.yaml": [
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata,
        spec: {
          replicas: 1,
          selector: { matchLabels: selector },
          strategy: { type: "Recreate" },
          template: {
            metadata: { labels: selector },
            spec: {
              automountServiceAccountToken: false,
              containers: [
                {
                  // CLIProxyAPI hashes the management key in place and stores panel assets beside the config.
                  args: [
                    "umask 077; cp /config/config.yaml /tmp/config.yaml; exec /CLIProxyAPI/CLIProxyAPI -config /tmp/config.yaml",
                  ],
                  command: ["/bin/sh", "-ec"],
                  env: [{ name: "HOME", value: "/tmp" }],
                  image,
                  name,
                  ports: [{ containerPort: port, name: "http" }],
                  readinessProbe: {
                    periodSeconds: 5,
                    tcpSocket: { port: "http" },
                  },
                  resources: {
                    limits: { "ephemeral-storage": "1Gi", memory: "1Gi" },
                    requests: {
                      cpu: "50m",
                      "ephemeral-storage": "100Mi",
                      memory: "128Mi",
                    },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    readOnlyRootFilesystem: true,
                    runAsNonRoot: true,
                    runAsUser: 1000,
                  },
                  volumeMounts: [
                    { mountPath: "/config", name: "config", readOnly: true },
                    { mountPath: "/state", name: "state" },
                    { mountPath: "/tmp", name: "tmp" },
                  ],
                  workingDir: "/tmp",
                },
              ],
              securityContext: {
                fsGroup: 1000,
                seccompProfile: { type: "RuntimeDefault" },
              },
              volumes: [
                { name: "config", secret: { secretName: name } },
                { name: "state", persistentVolumeClaim: { claimName: name } },
                { emptyDir: {}, name: "tmp" },
              ],
            },
          },
        },
      },
    ],
    "externalsecret.yaml": [
      {
        apiVersion: "external-secrets.io/v1",
        kind: "ExternalSecret",
        metadata,
        spec: {
          data: [
            access,
            {
              remoteRef: { key: `${name}/management-key` },
              secretKey: "management",
            },
            ...keyProviderRefs(keyProviders),
          ],
          refreshInterval: "1h",
          secretStoreRef: store,
          target: {
            creationPolicy: "Owner",
            name,
            template: {
              data: {
                "config.yaml": `${config}${keyProviderConfig(keyProviders)}`,
              },
              engineVersion: "v2",
            },
          },
        },
      },
      {
        apiVersion: "external-secrets.io/v1",
        kind: "ExternalSecret",
        metadata: { ...metadata, name: `${name}-client` },
        spec: {
          data: [access],
          refreshInterval: "1h",
          secretStoreRef: store,
          target: {
            creationPolicy: "Owner",
            name: `${name}-client`,
            template: {
              data: { token: `${accessKey}{{ .access | trim }}` },
              engineVersion: "v2",
            },
          },
        },
      },
    ],
    "netpol.yaml": [
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata,
        spec: {
          egress: [
            dnsEgress,
            { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
          ],
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
                  },
                },
                {
                  podSelector: {
                    matchExpressions: [
                      {
                        key: "app",
                        operator: "In",
                        values: ["t3code", "t3code-desktop"],
                      },
                    ],
                  },
                },
              ],
              ports: [{ port, protocol: "TCP" }],
            },
          ],
          podSelector: { matchLabels: selector },
          policyTypes: ["Ingress", "Egress"],
        },
      },
    ],
    "pvc.yaml": [
      {
        apiVersion: "v1",
        kind: "PersistentVolumeClaim",
        metadata,
        spec: {
          accessModes: ["ReadWriteOnce"],
          resources: { requests: { storage: "1Gi" } },
        },
      },
    ],
    "service.yaml": [
      {
        apiVersion: "v1",
        kind: "Service",
        metadata,
        spec: { ports: [{ name: "http", port, targetPort: "http" }], selector },
      },
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "Ingress",
        // Standalone: the shared ingress ProxyGroup is not installed yet.
        metadata: {
          ...metadata,
          annotations: { "tailscale.com/tags": "tag:k8s-operator" },
        },
        spec: {
          defaultBackend: { service: { name, port: { number: port } } },
          ingressClassName: "tailscale",
          tls: [{ hosts: [name] }],
        },
      },
    ],
  } satisfies ManifestBundle;
};
const personal = hub("cliproxyapi-personal", personalKeyProviders);
const work = hub("cliproxyapi-work");
export const manifests = {
  "configmap.yaml": [
    {
      apiVersion: "v1",
      data: hubTools,
      kind: "ConfigMap",
      metadata: { name: "cliproxyapi-tools", namespace: "agents" },
    },
  ],
  "deployment.yaml": [
    ...personal["deployment.yaml"],
    ...work["deployment.yaml"],
  ],
  "externalsecret.yaml": [
    ...personal["externalsecret.yaml"],
    ...work["externalsecret.yaml"],
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "cliproxyapi" },
        },
      ],
      resources: [
        "configmap.yaml",
        "externalsecret.yaml",
        "pvc.yaml",
        "netpol.yaml",
        "service.yaml",
        "deployment.yaml",
      ],
    }),
  ],
  "netpol.yaml": [...personal["netpol.yaml"], ...work["netpol.yaml"]],
  "pvc.yaml": [...personal["pvc.yaml"], ...work["pvc.yaml"]],
  "service.yaml": [...personal["service.yaml"], ...work["service.yaml"]],
} satisfies ManifestBundle;
