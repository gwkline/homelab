import {
  externalSecret,
  kustomization,
  tailnetIngress,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=dbeaver/cloudbeaver
export const CLOUDBEAVER_IMAGE =
  "dbeaver/cloudbeaver:26.2.4@sha256:1b9e645bbbf44d5f8aefa4fca740311e438bc9255ecec2c8be2244744d5f603c";

const name = "cloudbeaver";
const namespace = "agents";
const app = { app: name };
const metadata = { name, namespace };
const port = 8978;
const httpGet = { path: "/", port: "http" };
const admin = "cloudbeaver-admin";
const headless = "cloudbeaver-headless";
const initialDatasources = "cloudbeaver-initial-datasources";
const initialDatasourcesFile = "initial-data-sources.conf";
const initialConfig = `{
  "folders": {},
  "connections": {
    "pg-primary-knowledge": {
      "provider": "postgresql",
      "driver": "postgres-jdbc",
      "name": "Postgres (knowledge)",
      "description": "pg-primary, read-only role cloudbeaver_ro",
      "save-password": true,
      "read-only": true,
      "configuration": {
        "host": "pg-primary-rw.database.svc",
        "port": "5432",
        "database": "knowledge",
        "configurationType": "MANUAL",
        "auth-model": "native"
      }
    }
  }
}
`;

export const manifests = {
  "externalsecret.yaml": [
    externalSecret(admin, namespace, admin, ["username", "password"]),
  ],
  "ingress.yaml": [tailnetIngress(name, namespace)],
  "initial-datasources.yaml": [
    {
      apiVersion: "v1",
      data: {
        [initialDatasourcesFile]: initialConfig,
      },
      kind: "ConfigMap",
      metadata: { name: initialDatasources, namespace },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      namespace,
      resources: [
        "externalsecret.yaml",
        "initial-datasources.yaml",
        "statefulset.yaml",
        "service.yaml",
        "ingress.yaml",
      ],
    }),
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
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: headless, namespace },
      spec: {
        clusterIP: "None",
        ports: [{ name: "http", port }],
        selector: app,
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-tailscale-to-cloudbeaver", namespace },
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
      metadata: { name: "cloudbeaver-egress-db-only", namespace },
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
          {
            ports: [{ port: 5432, protocol: "TCP" }],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "database" },
                },
                podSelector: {
                  matchLabels: {
                    "cnpg.io/cluster": "pg-primary",
                    "cnpg.io/instanceRole": "primary",
                  },
                },
              },
            ],
          },
        ],
        podSelector: { matchLabels: app },
        policyTypes: ["Egress"],
      },
    },
  ],
  "statefulset.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata,
      spec: {
        replicas: 1,
        selector: { matchLabels: app },
        serviceName: headless,
        template: {
          metadata: { labels: app },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "CLOUDBEAVER_APP_ANONYMOUS_ACCESS_ENABLED",
                    value: "false",
                  },
                  { name: "JAVA_OPTS", value: "-Xms128m -Xmx768m" },
                  { name: "CB_SERVER_NAME", value: "homelab" },
                  {
                    name: "CB_ADMIN_NAME",
                    valueFrom: {
                      secretKeyRef: { key: "username", name: admin },
                    },
                  },
                  {
                    name: "CB_ADMIN_PASSWORD",
                    valueFrom: {
                      secretKeyRef: { key: "password", name: admin },
                    },
                  },
                ],
                image: CLOUDBEAVER_IMAGE,
                name,
                ports: [{ containerPort: port, name: "http" }],
                readinessProbe: { httpGet, periodSeconds: 30 },
                resources: {
                  limits: { "ephemeral-storage": "1Gi", memory: "1Gi" },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "64Mi",
                    memory: "512Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  runAsGroup: 8978,
                  runAsNonRoot: true,
                  runAsUser: 8978,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet,
                  periodSeconds: 5,
                },
                volumeMounts: [
                  {
                    mountPath: "/opt/cloudbeaver/workspace",
                    name: "workspace",
                  },
                  { mountPath: "/tmp", name: "tmp" },
                  {
                    mountPath: `/opt/cloudbeaver/conf/${initialDatasourcesFile}`,
                    name: "initial-datasources",
                    readOnly: true,
                    subPath: initialDatasourcesFile,
                  },
                ],
              },
            ],
            securityContext: {
              fsGroup: 8978,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: { type: "RuntimeDefault" },
            },
            volumes: [
              { emptyDir: { sizeLimit: "128Mi" }, name: "tmp" },
              {
                configMap: { name: initialDatasources },
                name: "initial-datasources",
              },
            ],
          },
        },
        volumeClaimTemplates: [
          {
            metadata: { name: "workspace" },
            spec: {
              accessModes: ["ReadWriteOnce"],
              resources: { requests: { storage: "1Gi" } },
            },
          },
        ],
      },
    },
  ],
} satisfies ManifestBundle;
