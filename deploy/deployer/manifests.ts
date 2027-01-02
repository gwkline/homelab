import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const opsImage =
  "ghcr.io/gwkline/homelab/ops@sha256:a1a197efc7b4e50e15be55b5c4912f4c9ba6a72904a179792082495efd8cba60";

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
        // First-time server-side apply checks create with the name from the PATCH URL.
        {
          apiGroups: [""],
          resourceNames: ["cliproxyapi-tools", "t3code-desktop-workspaces"],
          resources: ["configmaps"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: [""],
          resourceNames: ["cliproxyapi-personal", "cliproxyapi-work"],
          resources: ["persistentvolumeclaims", "services"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: ["networking.k8s.io"],
          resourceNames: ["cliproxyapi-personal", "cliproxyapi-work"],
          resources: ["ingresses"],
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
        {
          apiGroups: [""],
          resources: ["serviceaccounts"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: ["rbac.authorization.k8s.io"],
          resources: ["roles", "rolebindings"],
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
      metadata: { name: "deployer", namespace: "backup" },
      rules: [
        {
          apiGroups: ["batch"],
          resources: ["cronjobs"],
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
        {
          apiGroups: ["rbac.authorization.k8s.io"],
          resources: ["roles", "rolebindings"],
          verbs: ["get", "create", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: { name: "deployer", namespace: "backup" },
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
        {
          apiGroups: ["rbac.authorization.k8s.io"],
          resources: ["roles", "rolebindings"],
          verbs: ["get", "create", "patch"],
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
        {
          apiGroups: ["rbac.authorization.k8s.io"],
          resources: ["roles", "rolebindings"],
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
        {
          apiGroups: ["rbac.authorization.k8s.io"],
          resources: ["roles", "rolebindings"],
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
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRole",
      metadata: { name: "deployer-namespaces" },
      rules: [
        {
          apiGroups: [""],
          resources: ["namespaces"],
          verbs: ["get", "create", "patch"],
        },
        {
          apiGroups: ["rbac.authorization.k8s.io"],
          resources: ["clusterroles", "clusterrolebindings"],
          verbs: ["get", "create", "patch"],
        },
      ],
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "ClusterRoleBinding",
      metadata: { name: "deployer-namespaces" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: "deployer-namespaces",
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
