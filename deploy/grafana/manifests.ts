import {
  dnsEgress,
  externalSecret,
  kustomization,
  publicInternet,
  tailnetIngress,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=grafana/grafana
export const GRAFANA_IMAGE =
  "grafana/grafana:13.2.6@sha256:b21409d7951ddcfd63a4b49083e4ef2cc35bc1437d071813bf82bfb238b00bca";

const name = "grafana";
const namespace = "agents";
const app = { app: name };
const metadata = { name, namespace };
const port = 3000;
const httpGet = { path: "/api/health", port: "http" };
const admin = "grafana-admin";
const ntfy = "grafana-ntfy";

const secretEnv = (env: string, secret: string, key: string) => ({
  name: env,
  valueFrom: { secretKeyRef: { key, name: secret } },
});

const toPods = (pods: string, podPort: number) =>
  ({
    ports: [{ port: podPort, protocol: "TCP" }],
    to: [{ podSelector: { matchLabels: { app: pods } } }],
  }) as const;

export const manifests = {
  "admin-secret.yaml": [
    {
      apiVersion: "external-secrets.io/v1",
      kind: "ExternalSecret",
      metadata: { name: admin, namespace },
      spec: {
        data: [
          { remoteRef: { key: `${admin}/password` }, secretKey: "password" },
        ],
        refreshInterval: "1h",
        secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
        target: {
          creationPolicy: "Owner",
          name: admin,
          template: {
            data: { "admin-password": "{{ .password | trim }}" },
            engineVersion: "v2",
          },
        },
      },
    },
  ],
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
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  { name: "GF_PATHS_DATA", value: "/var/lib/grafana" },
                  { name: "GF_PATHS_LOGS", value: "/var/lib/grafana/log" },
                  {
                    name: "GF_PATHS_PLUGINS",
                    value: "/var/lib/grafana/plugins",
                  },
                  {
                    name: "GF_PATHS_PROVISIONING",
                    value: "/etc/grafana/provisioning",
                  },
                  { name: "GF_AUTH_ANONYMOUS_ENABLED", value: "true" },
                  { name: "GF_AUTH_ANONYMOUS_ORG_ROLE", value: "Viewer" },
                  { name: "GF_AUTH_DISABLE_LOGIN_FORM", value: "false" },
                  { name: "GF_SECURITY_ADMIN_USER", value: "admin" },
                  secretEnv(
                    "GF_SECURITY_ADMIN_PASSWORD",
                    admin,
                    "admin-password"
                  ),
                  { name: "GF_USERS_ALLOW_SIGN_UP", value: "false" },
                  secretEnv("NTFY_URL", ntfy, "url"),
                ],
                image: GRAFANA_IMAGE,
                name,
                ports: [{ containerPort: port, name: "http" }],
                readinessProbe: { httpGet, periodSeconds: 30 },
                resources: {
                  limits: { "ephemeral-storage": "1536Mi", memory: "1Gi" },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "64Mi",
                    memory: "256Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  runAsGroup: 1000,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 30,
                  httpGet,
                  periodSeconds: 5,
                },
                volumeMounts: [
                  { mountPath: "/var/lib/grafana", name: "data" },
                  {
                    mountPath: "/etc/grafana/provisioning/datasources",
                    name: "provisioning-datasources",
                    readOnly: true,
                  },
                  {
                    mountPath: "/etc/grafana/provisioning/dashboards",
                    name: "provisioning-dashboards",
                    readOnly: true,
                  },
                  {
                    mountPath: "/etc/grafana/provisioning/alerting",
                    name: "provisioning-alerting",
                    readOnly: true,
                  },
                  {
                    mountPath: "/etc/grafana/dashboards",
                    name: "dashboards",
                    readOnly: true,
                  },
                ],
              },
            ],
            securityContext: {
              fsGroup: 1000,
              seccompProfile: { type: "RuntimeDefault" },
            },
            volumes: [
              { emptyDir: { sizeLimit: "1Gi" }, name: "data" },
              {
                configMap: { name: "grafana-datasources" },
                name: "provisioning-datasources",
              },
              {
                configMap: { name: "grafana-dashboard-provider" },
                name: "provisioning-dashboards",
              },
              {
                configMap: { name: "grafana-alerting" },
                name: "provisioning-alerting",
              },
              {
                configMap: { name: "grafana-dashboards" },
                name: "dashboards",
              },
            ],
          },
        },
      },
    },
  ],
  "ingress.yaml": [tailnetIngress(name, namespace)],
  "kustomization.yaml": [
    kustomization({
      // Hash-suffixed names, so a dashboard or provisioning change rolls Grafana.
      configMapGenerator: [
        {
          files: [
            "factory-jobs",
            "logs",
            "nodes",
            "postgres",
            "tailscale",
            "workloads",
          ].map((dashboard) => `dashboards/homelab-${dashboard}.json`),
          name: "grafana-dashboards",
        },
        {
          files: [
            "provisioning/datasources/loki.yaml",
            "provisioning/datasources/victoriametrics.yaml",
          ],
          name: "grafana-datasources",
        },
        {
          files: ["provisioning/dashboards/provider.yaml"],
          name: "grafana-dashboard-provider",
        },
        {
          files: [
            "provisioning/alerting/contact-points.yaml",
            "provisioning/alerting/rules.yaml",
          ],
          name: "grafana-alerting",
        },
      ],
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      namespace,
      resources: [
        "deployment.yaml",
        "service.yaml",
        "ingress.yaml",
        "netpol.yaml",
        "admin-secret.yaml",
        "ntfy-secret.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-tailscale-to-grafana", namespace },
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
      metadata: { name: "grafana-egress", namespace },
      spec: {
        egress: [
          dnsEgress,
          toPods("loki", 3100),
          toPods("victoriametrics", 8428),
          // The ntfy contact point.
          { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
        ],
        podSelector: { matchLabels: app },
        policyTypes: ["Egress"],
      },
    },
  ],
  "ntfy-secret.yaml": [externalSecret(ntfy, namespace, ntfy, ["url"])],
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
