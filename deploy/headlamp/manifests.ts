import {
  kustomization,
  tailnetIngress,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=ghcr.io/headlamp-k8s/headlamp
export const HEADLAMP_IMAGE =
  "ghcr.io/headlamp-k8s/headlamp:v0.46.0@sha256:8a0ef97527544baa2b35825940ddf4db6e2d09c30cd5aa31fd269ff604cc8b75";

const name = "headlamp";
const namespace = "agents";
const app = { app: name };
const metadata = { name, namespace };
const port = 4466;
const httpGet = { path: "/", port: "http" };
const read = ["get", "list", "watch"];
const rbacApi = "rbac.authorization.k8s.io";
const rbacVersion = `${rbacApi}/v1`;

export const manifests = {
  "deployment.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata,
      spec: {
        replicas: 1,
        selector: { matchLabels: app },
        template: {
          metadata: { labels: app },
          spec: {
            automountServiceAccountToken: true,
            containers: [
              {
                args: ["-in-cluster", "-unsafe-use-service-account-token"],
                image: HEADLAMP_IMAGE,
                name,
                ports: [{ containerPort: port, name: "http" }],
                readinessProbe: { httpGet, periodSeconds: 30 },
                resources: {
                  limits: { "ephemeral-storage": "512Mi", memory: "512Mi" },
                  requests: {
                    cpu: "50m",
                    "ephemeral-storage": "64Mi",
                    memory: "128Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  runAsNonRoot: true,
                  runAsUser: 100,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet,
                  periodSeconds: 5,
                },
              },
            ],
            securityContext: { seccompProfile: { type: "RuntimeDefault" } },
            serviceAccountName: name,
          },
        },
      },
    },
  ],
  "ingress.yaml": [tailnetIngress(name, namespace)],
  "kustomization.yaml": [
    kustomization({
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      namespace,
      resources: [
        "rbac.yaml",
        "deployment.yaml",
        "service.yaml",
        "ingress.yaml",
        "netpol.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-tailscale-to-headlamp", namespace },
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
      metadata: { name: "headlamp-egress", namespace },
      spec: {
        egress: [
          {
            ports: [
              { port: 53, protocol: "UDP" },
              { port: 53, protocol: "TCP" },
            ],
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
        podSelector: { matchLabels: app },
        policyTypes: ["Egress"],
      },
    },
  ],
  "rbac.yaml": [
    { apiVersion: "v1", kind: "ServiceAccount", metadata },
    {
      apiVersion: rbacVersion,
      kind: "ClusterRole",
      metadata: { name: "headlamp-readonly" },
      rules: [
        {
          apiGroups: [""],
          resources: [
            "pods",
            "pods/status",
            "pods/log",
            "events",
            "namespaces",
            "nodes",
            "services",
          ],
          verbs: read,
        },
        {
          apiGroups: ["apps"],
          resources: [
            "deployments",
            "statefulsets",
            "daemonsets",
            "replicasets",
          ],
          verbs: read,
        },
        { apiGroups: ["batch"], resources: ["jobs", "cronjobs"], verbs: read },
        { apiGroups: ["events.k8s.io"], resources: ["events"], verbs: read },
        {
          apiGroups: ["metrics.k8s.io"],
          resources: ["nodes", "pods"],
          verbs: ["get", "list"],
        },
        {
          nonResourceURLs: [
            "/healthz",
            "/livez",
            "/readyz",
            "/version",
            "/api",
            "/apis",
          ],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: rbacVersion,
      kind: "ClusterRoleBinding",
      metadata: { name: "headlamp-readonly" },
      roleRef: {
        apiGroup: rbacApi,
        kind: "ClusterRole",
        name: "headlamp-readonly",
      },
      subjects: [{ kind: "ServiceAccount", ...metadata }],
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata,
      spec: {
        ports: [{ name: "http", port: 80, targetPort: "http" }],
        selector: app,
        type: "ClusterIP",
      },
    },
  ],
} satisfies ManifestBundle;
