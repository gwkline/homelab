import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const opsImage =
  "ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7";

export const manifests = {
  "cronjob.yaml": [
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "deployer", namespace: "agents" },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 210,
            backoffLimit: 0,
            template: {
              metadata: { labels: { app: "deployer" } },
              spec: {
                containers: [
                  {
                    command: ["/usr/local/lib/deployer/deploy"],
                    image: opsImage,
                    name: "deployer",
                    resources: {
                      limits: { memory: "256Mi" },
                      requests: { cpu: "50m", memory: "64Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [{ mountPath: "/tmp", name: "tmp" }],
                  },
                ],
                restartPolicy: "Never",
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                serviceAccountName: "deployer",
                volumes: [{ emptyDir: { sizeLimit: "256Mi" }, name: "tmp" }],
              },
            },
            ttlSecondsAfterFinished: 3600,
          },
        },
        schedule: "* * * * *",
        startingDeadlineSeconds: 20,
        successfulJobsHistoryLimit: 1,
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "deployer" },
        },
      ],
      resources: ["rbac.yaml", "cronjob.yaml", "rollback.yaml"],
    }),
  ],
  "rbac.yaml": [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: { name: "deployer", namespace: "agents" },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: { name: "deployer", namespace: "agents" },
      rules: [
        {
          apiGroups: ["apps"],
          resources: ["deployments", "statefulsets"],
          verbs: ["get", "list", "watch", "create", "patch"],
        },
        { apiGroups: [""], resources: ["pods"], verbs: ["list", "delete"] },
        {
          apiGroups: ["batch"],
          resources: ["cronjobs"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: [""],
          resourceNames: ["deployer-rollback"],
          resources: ["configmaps"],
          verbs: ["get", "patch"],
        },
        {
          apiGroups: ["networking.k8s.io"],
          resources: ["networkpolicies"],
          verbs: ["get", "create", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: { name: "deployer", namespace: "agents" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "deployer",
      },
      subjects: [
        { kind: "ServiceAccount", name: "deployer", namespace: "agents" },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: { name: "deployer", namespace: "work" },
      rules: [
        {
          apiGroups: ["apps"],
          resources: ["statefulsets"],
          verbs: ["get", "list", "watch", "create", "patch"],
        },
        { apiGroups: [""], resources: ["pods"], verbs: ["list", "delete"] },
        {
          apiGroups: [""],
          resourceNames: [
            "work-docker-desktop-endpoint",
            "work-desktop-vm-cli",
          ],
          resources: ["configmaps"],
          verbs: ["get", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: { name: "deployer", namespace: "work" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "deployer",
      },
      subjects: [
        { kind: "ServiceAccount", name: "deployer", namespace: "agents" },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: { name: "deployer", namespace: "sandbox" },
      rules: [
        {
          apiGroups: ["batch"],
          resources: ["cronjobs"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: [""],
          resources: ["configmaps", "serviceaccounts"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: ["networking.k8s.io"],
          resources: ["networkpolicies"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: ["external-secrets.io"],
          resources: ["externalsecrets"],
          verbs: ["get", "create", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: { name: "deployer", namespace: "sandbox" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "deployer",
      },
      subjects: [
        { kind: "ServiceAccount", name: "deployer", namespace: "agents" },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "Role",
      metadata: { name: "deployer", namespace: "email-agent" },
      rules: [
        {
          apiGroups: ["apps"],
          resources: ["deployments"],
          verbs: ["get", "list", "watch", "create", "patch"],
        },
        { apiGroups: [""], resources: ["pods"], verbs: ["list"] },
        {
          apiGroups: [""],
          resources: ["configmaps"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: ["networking.k8s.io"],
          resources: ["networkpolicies"],
          verbs: ["get", "create", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: { name: "deployer", namespace: "email-agent" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "deployer",
      },
      subjects: [
        { kind: "ServiceAccount", name: "deployer", namespace: "agents" },
      ],
    },
  ],
  "rollback.yaml": [
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "deployer-rollback", namespace: "agents" },
    },
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "deployer-rollback", namespace: "agents" },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 1,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 220,
            backoffLimit: 0,
            template: {
              metadata: { labels: { app: "deployer" } },
              spec: {
                containers: [
                  {
                    command: ["/usr/local/lib/deployer/rollback"],
                    image: opsImage,
                    name: "rollback",
                    resources: {
                      limits: { memory: "128Mi" },
                      requests: { cpu: "25m", memory: "32Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                    volumeMounts: [{ mountPath: "/tmp", name: "tmp" }],
                  },
                ],
                restartPolicy: "Never",
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                serviceAccountName: "deployer",
                volumes: [{ emptyDir: { sizeLimit: "16Mi" }, name: "tmp" }],
              },
            },
            ttlSecondsAfterFinished: 3600,
          },
        },
        schedule: "* * * * *",
        startingDeadlineSeconds: 45,
        successfulJobsHistoryLimit: 1,
      },
    },
  ],
} satisfies ManifestBundle;
