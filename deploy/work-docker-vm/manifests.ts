import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const namespace = "work";
const rbacApi = "rbac.authorization.k8s.io";
const rbacVersion = `${rbacApi}/v1`;

const watchRbac = (name: string, podName: string) =>
  [
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: { name, namespace: "agents" },
    },
    {
      apiVersion: rbacVersion,
      kind: "Role",
      metadata: { name, namespace },
      rules: [
        {
          apiGroups: [""],
          resourceNames: [podName],
          resources: ["pods"],
          verbs: ["get"],
        },
      ],
    },
    {
      apiVersion: rbacVersion,
      kind: "RoleBinding",
      metadata: { name, namespace },
      roleRef: { apiGroup: rbacApi, kind: "Role", name },
      subjects: [{ kind: "ServiceAccount", name, namespace: "agents" }],
    },
    {
      apiVersion: "v1",
      kind: "Secret",
      metadata: {
        annotations: { "kubernetes.io/service-account.name": name },
        name: `${name}-token`,
        namespace: "agents",
      },
      type: "kubernetes.io/service-account-token",
    },
  ] as const;

const egress = (cidr: string, ports: readonly number[]) => ({
  ports: ports.map((port) => ({ port, protocol: "TCP" as const })),
  to: [{ ipBlock: { cidr } }],
});

export const manifests = {
  "desktop-egress.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "work-docker-egress-desktop", namespace },
      spec: {
        egress: [
          egress("10.42.0.1/32", [2376, 2377]),
          egress("10.42.1.1/32", [2376, 2377, 2222]),
        ],
        podSelector: { matchLabels: { app: "work-t3code-desktop" } },
        policyTypes: ["Egress"],
      },
    },
  ],
  "desktop-watch-rbac.yaml": watchRbac(
    "work-docker-desktop-watch",
    "work-t3code-desktop-0"
  ),
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "work-docker-vm" },
        },
      ],
      resources: ["desktop-watch-rbac.yaml", "desktop-egress.yaml"],
    }),
  ],
} satisfies ManifestBundle;
