import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const name = "write-like-gavin";
const namespace = "agents";
const app = (label: string) => ({ matchLabels: { app: label } });
const peer = (label: string) => ({ podSelector: app(label) });
const tcp = (port: number) => ({ port, protocol: "TCP" as const });

const dependencyIngress = (dependency: string, port: number) => ({
  apiVersion: "networking.k8s.io/v1" as const,
  kind: "NetworkPolicy" as const,
  metadata: { name: `${name}-to-${dependency}`, namespace },
  spec: {
    ingress: [{ from: [peer(name)], ports: [tcp(port)] }],
    podSelector: app(dependency),
    policyTypes: ["Ingress"] as const,
  },
});

export const manifests = {
  "deployment.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name, namespace },
      spec: {
        replicas: 1,
        selector: app(name),
        template: {
          metadata: { labels: { app: name } },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  { name: "CHAT_MODEL_NAME", value: "qwen3:8b" },
                  {
                    name: "KNOWLEDGE_API_TOKEN_FILE",
                    value: "/secrets/knowledge/token",
                  },
                  {
                    name: "WRITE_LIKE_GAVIN_TOKEN_FILE",
                    value: "/secrets/rewrite/token",
                  },
                ],
                image: "ghcr.io/gwkline/homelab/write-like-gavin:latest",
                imagePullPolicy: "Always",
                livenessProbe: { httpGet: { path: "/healthz", port: "http" } },
                name,
                ports: [{ containerPort: 3000, name: "http" }],
                readinessProbe: {
                  httpGet: { path: "/readyz", port: "http" },
                  timeoutSeconds: 3,
                },
                resources: {
                  limits: { memory: "256Mi" },
                  requests: { cpu: "50m", memory: "64Mi" },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  readOnlyRootFilesystem: true,
                },
                volumeMounts: [
                  {
                    mountPath: "/secrets/knowledge",
                    name: "knowledge-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/secrets/rewrite",
                    name: "rewrite-token",
                    readOnly: true,
                  },
                ],
              },
            ],
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: { type: "RuntimeDefault" },
            },
            volumes: [
              {
                name: "knowledge-token",
                secret: { secretName: "knowledge-api-token" },
              },
              {
                name: "rewrite-token",
                secret: { secretName: "write-like-gavin-token" },
              },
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
      metadata: { name: "write-like-gavin-token", namespace },
      spec: {
        data: [
          {
            remoteRef: { key: "write-like-gavin-token/token" },
            secretKey: "token",
          },
        ],
        refreshInterval: "24h",
        secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
        target: { creationPolicy: "Owner", name: "write-like-gavin-token" },
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      namespace,
      resources: [
        "deployment.yaml",
        "externalsecret.yaml",
        "netpol.yaml",
        "service.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: `${name}-egress`, namespace },
      spec: {
        egress: [
          { ports: [tcp(3000)], to: [peer("knowledge-retrieval")] },
          { ports: [tcp(8080)], to: [peer("chat-model")] },
          {
            ports: [tcp(53), { port: 53, protocol: "UDP" }],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
                },
                podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
              },
            ],
          },
        ],
        podSelector: app(name),
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: `allow-to-${name}`, namespace },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: { "write-like-gavin-client": "true" },
                },
              },
            ],
            ports: [tcp(3000)],
          },
        ],
        podSelector: app(name),
        policyTypes: ["Ingress"],
      },
    },
    dependencyIngress("knowledge-retrieval", 3000),
    dependencyIngress("chat-model", 8080),
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name, namespace },
      spec: {
        ports: [{ name: "http", port: 3000, targetPort: "http" }],
        selector: { app: name },
        type: "ClusterIP",
      },
    },
  ],
} satisfies ManifestBundle;
