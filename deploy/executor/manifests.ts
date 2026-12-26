import {
  dnsEgress,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=ghcr.io/usefulsoftwareco/executor-selfhost
export const EXECUTOR_IMAGE =
  "ghcr.io/usefulsoftwareco/executor-selfhost:2.0.0-beta.107@sha256:9ecc3c9f185794ab6673c09cf04694cf780eafb54acc3fc40703c1d8eb41cae0";

// Same digest-pinned restic image as nas-backup, so the offsite backup
// tooling moves in lockstep.
// renovate: datasource=docker depName=docker.io/restic/restic
export const RESTIC_IMAGE =
  "docker.io/restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a";

const name = "executor";
const namespace = "agents";
const app = { app: name };
const metadata = { name, namespace };
const port = 4400;
const servicePort = 8080;
const httpGet = { path: "/health", port: "http" };

const backupName = "executor-backup";
const backupApp = { app: backupName };
const backupB2Secret = "executor-backup-b2";
const backupResticSecret = "executor-backup-restic";

const secretEnv = (env: string, secret: string, key: string) => ({
  name: env,
  valueFrom: { secretKeyRef: { key, name: secret } },
});

const storedSecret = (
  secret: string,
  data: readonly (readonly [secretKey: string, key: string])[]
) =>
  ({
    apiVersion: "external-secrets.io/v1",
    kind: "ExternalSecret",
    metadata: { name: secret, namespace },
    spec: {
      data: data.map(([secretKey, key]) => ({
        remoteRef: { key },
        secretKey,
      })),
      refreshInterval: "1h",
      secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
      target: { name: secret },
    },
  }) as const;

export const manifests = {
  "backup-cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { labels: backupApp, name: backupName, namespace },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 5,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 3600,
            backoffLimit: 2,
            template: {
              metadata: { labels: backupApp },
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    args: [
                      [
                        "set -eu",
                        "restic init 2>/dev/null || true",
                        "# 4000 KiB/s ~= 32 Mbps, the same uplink-politeness cap as",
                        "# nas-backup, so a first seed cannot starve remote sessions.",
                        "restic backup /data --limit-upload 4000 --verbose=1",
                        "# The repo is at most 5 GiB, so unlike nas-backup's monthly",
                        "# verify/prune split, forgetting with --prune nightly is",
                        "# free and no unreferenced data is ever stored.",
                        "restic forget --keep-within 90d --prune --verbose=1",
                        "",
                      ].join("\n"),
                    ],
                    command: ["/bin/sh", "-c"],
                    env: [
                      secretEnv("B2_ACCOUNT_ID", backupB2Secret, "keyID"),
                      secretEnv("B2_ACCOUNT_KEY", backupB2Secret, "appKey"),
                      {
                        name: "RESTIC_REPOSITORY",
                        value: "b2:gwkline-homelab-nas:/restic-executor",
                      },
                      {
                        name: "RESTIC_PASSWORD_FILE",
                        value: "/etc/restic/password",
                      },
                      { name: "RESTIC_CACHE_DIR", value: "/cache" },
                    ],
                    image: RESTIC_IMAGE,
                    name: "restic",
                    resources: {
                      limits: { cpu: "2", memory: "1Gi" },
                      requests: { cpu: "100m", memory: "256Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [
                      { mountPath: "/cache", name: "cache" },
                      { mountPath: "/data", name: "data", readOnly: true },
                      {
                        mountPath: "/etc/restic",
                        name: "restic-password",
                        readOnly: true,
                      },
                      { mountPath: "/tmp", name: "tmp" },
                    ],
                  },
                ],
                restartPolicy: "Never",
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumes: [
                  { emptyDir: { sizeLimit: "1Gi" }, name: "cache" },
                  {
                    name: "data",
                    persistentVolumeClaim: {
                      claimName: "data-executor-0",
                      readOnly: true,
                    },
                  },
                  {
                    name: "restic-password",
                    secret: {
                      items: [{ key: "password", path: "password" }],
                      secretName: backupResticSecret,
                    },
                  },
                  { emptyDir: {}, name: "tmp" },
                ],
              },
            },
          },
        },
        schedule: "17 3 * * *",
        startingDeadlineSeconds: 60,
        successfulJobsHistoryLimit: 3,
      },
    },
  ],
  "backup-secrets.yaml": [
    storedSecret(backupB2Secret, [
      ["keyID", "backblaze-b2/keyID"],
      ["appKey", "backblaze-b2/appKey"],
    ]),
    storedSecret(backupResticSecret, [
      ["password", "restic-nas-password/password"],
    ]),
  ],
  "ingress.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/proxy-group": "homelab-ingress",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        ...metadata,
      },
      spec: {
        defaultBackend: { service: { name, port: { number: servicePort } } },
        ingressClassName: "tailscale",
        tls: [{ hosts: [name] }],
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
        "service.yaml",
        "statefulset.yaml",
        "netpol.yaml",
        "ingress.yaml",
        "pat.yaml",
        "oauth-clients.yaml",
        "backup-cronjob.yaml",
        "backup-secrets.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-to-executor", namespace },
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
            ],
            ports: [{ port, protocol: "TCP" }],
          },
          {
            // In-cluster MCP clients (hermes, t3code).
            from: [{ podSelector: {} }],
            ports: [{ port, protocol: "TCP" }],
          },
        ],
        podSelector: { matchLabels: app },
        policyTypes: ["Ingress", "Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "executor-backup-egress-public", namespace },
      spec: {
        egress: [
          dnsEgress,
          { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
        ],
        podSelector: { matchLabels: backupApp },
        policyTypes: ["Egress"],
      },
    },
  ],
  "oauth-clients.yaml": [
    storedSecret(
      "executor-oauth",
      [
        "google-client-id",
        "google-client-secret",
        "github-client-id",
        "github-client-secret",
      ].map((key) => [key, `executor-oauth/${key}`] as const)
    ),
  ],
  "pat.yaml": [
    storedSecret("executor-pat", [["token", "executor-pat/credential"]]),
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata,
      spec: {
        ports: [{ name: "http", port: servicePort, targetPort: "http" }],
        selector: app,
        type: "ClusterIP",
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
        serviceName: name,
        template: {
          metadata: { labels: app },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "TAILNET_NAME",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "tailnet-name",
                        name: "tailnet-env",
                      },
                    },
                  },
                  {
                    name: "BETTER_AUTH_URL",
                    value: "https://executor.$(TAILNET_NAME)",
                  },
                  {
                    name: "EXECUTOR_TRUSTED_PROXIES",
                    value: "10.42.0.0/16",
                  },
                  { name: "EXECUTOR_NO_UPDATE_CHECK", value: "1" },
                  secretEnv("EXECUTOR_API_KEY", "executor-auth", "api-key"),
                  secretEnv(
                    "EXECUTOR_ENCRYPTION_KEY",
                    "executor-auth",
                    "encryption-key"
                  ),
                  secretEnv(
                    "EXECUTOR_OAUTH_GOOGLE_CLIENT_ID",
                    "executor-oauth",
                    "google-client-id"
                  ),
                  secretEnv(
                    "EXECUTOR_OAUTH_GOOGLE_CLIENT_SECRET",
                    "executor-oauth",
                    "google-client-secret"
                  ),
                  secretEnv(
                    "EXECUTOR_OAUTH_GITHUB_CLIENT_ID",
                    "executor-oauth",
                    "github-client-id"
                  ),
                  secretEnv(
                    "EXECUTOR_OAUTH_GITHUB_CLIENT_SECRET",
                    "executor-oauth",
                    "github-client-secret"
                  ),
                ],
                image: EXECUTOR_IMAGE,
                livenessProbe: {
                  failureThreshold: 3,
                  httpGet,
                  periodSeconds: 30,
                  timeoutSeconds: 30,
                },
                name,
                ports: [{ containerPort: port, name: "http" }],
                readinessProbe: {
                  failureThreshold: 3,
                  httpGet,
                  periodSeconds: 30,
                  timeoutSeconds: 30,
                },
                resources: {
                  limits: { cpu: "1", memory: "2Gi" },
                  requests: { cpu: "250m", memory: "512Mi" },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 18,
                  httpGet,
                  periodSeconds: 10,
                  timeoutSeconds: 10,
                },
                volumeMounts: [
                  { mountPath: "/app/data", name: "data" },
                  { mountPath: "/app/motel-data", name: "telemetry" },
                ],
              },
            ],
            securityContext: {
              fsGroup: 1000,
              seccompProfile: { type: "RuntimeDefault" },
            },
            volumes: [{ emptyDir: {}, name: "telemetry" }],
          },
        },
        volumeClaimTemplates: [
          {
            metadata: { name: "data" },
            spec: {
              accessModes: ["ReadWriteOnce"],
              resources: { requests: { storage: "5Gi" } },
            },
          },
        ],
      },
    },
  ],
} satisfies ManifestBundle;
