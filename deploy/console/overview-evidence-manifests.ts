import { backupSchedules } from "../../apps/console/server/src/overview-evidence-backups.ts";

const name = "console-overview-evidence";
const labels = { app: name };
const metadata = { name, namespace: "agents" };
const rb = "rbac.authorization.k8s.io";
const serviceAccount = [{ kind: "ServiceAccount", name, namespace: "agents" }];

const backupAccess = (namespace: keyof typeof backupSchedules) =>
  [
    {
      apiVersion: `${rb}/v1`,
      kind: "Role",
      metadata: { name, namespace },
      rules: [
        {
          apiGroups: ["batch"],
          resourceNames: backupSchedules[namespace],
          resources: ["cronjobs"],
          verbs: ["get"],
        },
        { apiGroups: ["batch"], resources: ["jobs"], verbs: ["list"] },
        ...(namespace === "agents"
          ? [
              {
                apiGroups: [""],
                resourceNames: ["deployer-rollback"],
                resources: ["configmaps"],
                verbs: ["get"],
              },
              {
                apiGroups: [""],
                resourceNames: [name],
                resources: ["configmaps"],
                verbs: ["patch"],
              },
            ]
          : []),
        ...(namespace === "work"
          ? [
              {
                apiGroups: ["apps"],
                resourceNames: ["work-t3code"],
                resources: ["statefulsets"],
                verbs: ["get"],
              },
            ]
          : []),
      ],
    },
    {
      apiVersion: `${rb}/v1`,
      kind: "RoleBinding",
      metadata: { name, namespace },
      roleRef: { apiGroup: rb, kind: "Role", name },
      subjects: serviceAccount,
    },
  ] as const;

export const photosOverviewEvidenceAccess = backupAccess("photos");
export const nasOverviewEvidenceAccess = backupAccess("backup");

export const overviewEvidenceManifests = [
  { apiVersion: "v1", kind: "ServiceAccount", metadata },
  // Do not declare a data key; repeated applies must not replace snapshots.
  { apiVersion: "v1", kind: "ConfigMap", metadata },
  ...(["agents", "database", "work"] as const).flatMap(backupAccess),
  {
    apiVersion: `${rb}/v1`,
    kind: "ClusterRole",
    metadata: { name },
    rules: [
      {
        apiGroups: [""],
        resourceNames: ["agent-1"],
        resources: ["nodes", "nodes/stats"],
        verbs: ["get"],
      },
    ],
  },
  {
    apiVersion: `${rb}/v1`,
    kind: "ClusterRoleBinding",
    metadata: { name },
    roleRef: { apiGroup: rb, kind: "ClusterRole", name },
    subjects: serviceAccount,
  },
  {
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata,
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 2,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 50,
          backoffLimit: 0,
          template: {
            metadata: { labels },
            spec: {
              automountServiceAccountToken: true,
              containers: [
                {
                  env: [
                    { name: "CONSOLE_OVERVIEW_PUBLISH_ONLY", value: "true" },
                  ],
                  image: "ghcr.io/gwkline/homelab/console:latest",
                  imagePullPolicy: "Always",
                  name: "publisher",
                  resources: {
                    limits: {
                      cpu: "250m",
                      "ephemeral-storage": "16Mi",
                      memory: "128Mi",
                    },
                    requests: {
                      cpu: "25m",
                      "ephemeral-storage": "8Mi",
                      memory: "32Mi",
                    },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    readOnlyRootFilesystem: true,
                  },
                },
              ],
              enableServiceLinks: false,
              restartPolicy: "Never",
              securityContext: {
                runAsNonRoot: true,
                runAsUser: 1000,
                seccompProfile: { type: "RuntimeDefault" },
              },
              serviceAccountName: name,
            },
          },
        },
      },
      schedule: "* * * * *",
      startingDeadlineSeconds: 30,
      successfulJobsHistoryLimit: 1,
    },
  },
  {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: {
      ...metadata,
      labels: { "homelab.gwkline.io/kube-api-egress": "true" },
    },
    spec: {
      egress: [
        {
          ports: [
            { port: 443, protocol: "TCP" },
            { port: 6443, protocol: "TCP" },
          ],
          to: [
            "10.43.0.1/32",
            "127.0.0.2/32",
            "127.0.0.3/32",
            "127.0.0.4/32",
            "127.0.0.5/32",
          ].map((cidr) => ({ ipBlock: { cidr } })),
        },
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
          ports: [{ port: 8428, protocol: "TCP" }],
          to: [{ podSelector: { matchLabels: { app: "victoriametrics" } } }],
        },
        {
          ports: [{ port: 10_250, protocol: "TCP" }],
          // Fails closed until clusters/home/node/api-egress writes the
          // server 1 address here.
          to: [{ ipBlock: { cidr: "127.0.0.6/32" } }],
        },
      ],
      podSelector: { matchLabels: labels },
      policyTypes: ["Egress"],
    },
  },
  {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: { ...metadata, name: "victoriametrics-from-overview-evidence" },
    spec: {
      ingress: [
        {
          from: [{ podSelector: { matchLabels: labels } }],
          ports: [{ port: 8428, protocol: "TCP" }],
        },
      ],
      podSelector: { matchLabels: { app: "victoriametrics" } },
      policyTypes: ["Ingress"],
    },
  },
] as const;
