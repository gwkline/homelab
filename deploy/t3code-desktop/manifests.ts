import {
  dnsEgress,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const name = "t3code-desktop";
const namespace = "agents";
const app = { app: name };
const instance = `${name}-0`;
const headless = `${name}-headless`;
const workspaces = `${name}-workspaces`;
const opencode = `${name}-opencode`;
const t3state = `t3state-${name}`;
const port = 3773;
const clients = (profile: "personal" | "work") => {
  const hub = `http://cliproxyapi-${profile}.agents.svc.cluster.local:8317`;
  const clientSetup = `#!/bin/sh
set -eu
key=$(cat /opt/cliproxyapi/${profile}/token)
test -n "$key"
`;
  return {
    [`claude-${profile}`]: `${clientSetup}export ANTHROPIC_BASE_URL="${hub}"
export ANTHROPIC_AUTH_TOKEN="$key"
unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
exec /usr/local/bin/claude "$@"
`,
    [`codex-${profile}`]: String.raw`${clientSetup}export CLIPROXY_API_KEY="$key"
exec /usr/local/bin/codex \
  -c 'model_provider="cliproxy"' \
  -c 'model_providers.cliproxy.name="CLIProxyAPI"' \
  -c 'model_providers.cliproxy.base_url="${hub}/v1"' \
  -c 'model_providers.cliproxy.wire_api="responses"' \
  -c 'model_providers.cliproxy.env_key="CLIPROXY_API_KEY"' \
  -c 'model_providers.cliproxy.requires_openai_auth=false' \
  -c 'model_providers.cliproxy.supports_websockets=true' "$@"
`,
  };
};
const httpPorts = [{ name: "http", port, targetPort: "http" }];
const labels = {
  "app.kubernetes.io/managed-by": "kustomize",
  "app.kubernetes.io/part-of": "homelab",
};

const metadata = (resourceName: string) => ({
  labels,
  name: resourceName,
  namespace,
});

const configEnv = (env: string, config: string, key: string) => ({
  name: env,
  valueFrom: { configMapKeyRef: { key, name: config } },
});

const optionalSecretEnv = (env: string, secret: string, key: string) => ({
  name: env,
  valueFrom: { secretKeyRef: { key, name: secret, optional: true } },
});

const toPods = (pods: string, podPort: number) =>
  ({
    ports: [{ port: podPort, protocol: "TCP" }],
    to: [{ podSelector: { matchLabels: { app: pods } } }],
  }) as const;

export const manifests = {
  "configmap.yaml": [
    {
      apiVersion: "v1",
      data: {
        ...clients("personal"),
        ...clients("work"),
      },
      kind: "ConfigMap",
      metadata: metadata("cliproxyapi-tools"),
    },
    {
      apiVersion: "v1",
      data: {
        // Deliberately a subset of t3code-workspaces: no launchpad.
        repos: [
          "https://github.com/gwkline/homelab.git",
          "https://github.com/gwkline/personal-site.git",
          "https://github.com/gwkline/plantry.git",
          "",
        ].join("\n"),
      },
      kind: "ConfigMap",
      metadata: metadata(workspaces),
    },
  ],
  "externalsecret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: { name: opencode, namespace },
      spec: {
        data: [
          {
            remoteRef: { key: "opencode-go/token" },
            secretKey: "api_key",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
        target: {
          creationPolicy: "Owner",
          name: opencode,
          template: {
            // A trailing newline would break the JSON write.
            data: { token: "{{ .api_key | trim }}" },
            engineVersion: "v2",
          },
        },
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      resources: [
        "statefulset.yaml",
        "service.yaml",
        "netpol.yaml",
        "externalsecret.yaml",
        "configmap.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: `allow-tailscale-to-${name}`, namespace },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
                },
              },
            ],
            ports: [{ port, protocol: "TCP" }],
          },
        ],
        podSelector: { matchLabels: app },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: `${name}-egress`, namespace },
      spec: {
        egress: [
          dnsEgress,
          toPods("cliproxyapi-personal", 8317),
          toPods("cliproxyapi-work", 8317),
          toPods("executor", 4400),
          toPods("knowledge-retrieval", 3000),
          // Model APIs, GitHub, package registries.
          { to: [publicInternet] },
        ],
        podSelector: { matchLabels: app },
        policyTypes: ["Egress"],
      },
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: metadata(t3state),
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "50Gi" } },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: metadata(headless),
      spec: { clusterIP: "None", ports: httpPorts, selector: app },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: metadata(instance),
      spec: {
        ports: httpPorts,
        selector: { ...app, "statefulset.kubernetes.io/pod-name": instance },
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/proxy-group": "homelab-ingress",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        ...metadata(instance),
      },
      spec: {
        defaultBackend: {
          service: { name: instance, port: { number: port } },
        },
        ingressClassName: "tailscale",
        tls: [{ hosts: [instance] }],
      },
    },
  ],
  "statefulset.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: metadata(name),
      spec: {
        // Single standalone claims; keep at 1.
        replicas: 1,
        selector: { matchLabels: app },
        serviceName: headless,
        template: {
          metadata: { labels: app },
          spec: {
            automountServiceAccountToken: true,
            containers: [
              {
                env: [
                  { name: "GITHUB_TOKEN_FILE", value: "/secrets/token" },
                  configEnv("WORKSPACE_REPOS", workspaces, "repos"),
                  configEnv("EXECUTOR_MCP_URL", "t3code-executor", "mcp-url"),
                  configEnv(
                    "EXECUTOR_CLIENT_ID",
                    "t3code-executor",
                    "client-id"
                  ),
                  optionalSecretEnv(
                    "EXECUTOR_CLIENT_TOKEN",
                    "executor-client",
                    "token"
                  ),
                  optionalSecretEnv("OPENCODE_API_KEY", opencode, "token"),
                  optionalSecretEnv(
                    "CLAUDE_CODE_OAUTH_TOKEN",
                    "claude-oauth",
                    "token"
                  ),
                  // Tool caches persist on the t3state claim.
                  {
                    name: "PLAYWRIGHT_BROWSERS_PATH",
                    value: "/home/node/.t3/tools/playwright",
                  },
                  { name: "XDG_CACHE_HOME", value: "/home/node/.t3/cache" },
                  {
                    name: "npm_config_cache",
                    value: "/home/node/.t3/cache/npm",
                  },
                  { name: "UV_CACHE_DIR", value: "/home/node/.t3/cache/uv" },
                  { name: "CARGO_HOME", value: "/home/node/.t3/cache/cargo" },
                ],
                image: "ghcr.io/gwkline/homelab/t3code:latest",
                name: "t3code",
                ports: [{ containerPort: port, name: "http" }],
                resources: {
                  limits: { "ephemeral-storage": "8Gi", memory: "18Gi" },
                  requests: {
                    cpu: "1",
                    "ephemeral-storage": "1Gi",
                    memory: "4Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet: { path: "/", port: "http" },
                  periodSeconds: 10,
                },
                volumeMounts: [
                  {
                    mountPath: "/opt/cliproxyapi/bin",
                    name: "hub-tools",
                    readOnly: true,
                  },
                  {
                    mountPath: "/opt/cliproxyapi/personal",
                    name: "hub-personal",
                    readOnly: true,
                  },
                  {
                    mountPath: "/opt/cliproxyapi/work",
                    name: "hub-work",
                    readOnly: true,
                  },
                  { mountPath: "/data", name: "data" },
                  { mountPath: "/home/node", name: "home" },
                  { mountPath: "/home/node/.t3", name: "t3state" },
                  {
                    mountPath: "/secrets",
                    name: "github-token",
                    readOnly: true,
                  },
                  { mountPath: "/tmp", name: "tmp" },
                ],
              },
            ],
            nodeSelector: { "kubernetes.io/hostname": "gkline-desktop" },
            securityContext: {
              // RuntimeDefault blocks Chromium's user namespaces.
              appArmorProfile: {
                localhostProfile: "cri-containerd-t3",
                type: "Localhost",
              },
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: {
                localhostProfile: "chrome-sandbox-seccomp.json",
                type: "Localhost",
              },
            },
            serviceAccountName: "t3code-readonly",
            terminationGracePeriodSeconds: 60,
            volumes: [
              // The deployer can roll the desktop before bootstrap provisions the hub.
              {
                configMap: {
                  defaultMode: 365,
                  name: "cliproxyapi-tools",
                  optional: true,
                },
                name: "hub-tools",
              },
              {
                name: "hub-personal",
                secret: {
                  optional: true,
                  secretName: "cliproxyapi-personal-client",
                },
              },
              {
                name: "hub-work",
                secret: {
                  optional: true,
                  secretName: "cliproxyapi-work-client",
                },
              },
              {
                name: "github-token",
                secret: { optional: true, secretName: "github-token" },
              },
              {
                name: "t3state",
                persistentVolumeClaim: { claimName: t3state },
              },
              { emptyDir: {}, name: "home" },
              { emptyDir: {}, name: "tmp" },
            ],
          },
        },
        volumeClaimTemplates: [
          {
            metadata: { name: "data" },
            spec: {
              accessModes: ["ReadWriteOnce"],
              resources: { requests: { storage: "250Gi" } },
            },
          },
        ],
      },
    },
  ],
} satisfies ManifestBundle;
