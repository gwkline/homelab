import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import { kustomization } from "../../scripts/ci/manifest-schema.ts";

// k3s owns the packaged deployment, image and Corefile. Apply only the
// HA settings whenever any server reconciles the deployment.
export const manifests = {
  "ha.yaml": [
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "MutatingAdmissionPolicy",
      metadata: { name: "homelab-coredns-ha" },
      spec: {
        failurePolicy: "Fail",
        matchConditions: [
          {
            expression:
              "request.namespace == 'kube-system' && object.metadata.name == 'coredns'",
            name: "packaged-coredns",
          },
        ],
        matchConstraints: {
          resourceRules: [
            {
              apiGroups: ["apps"],
              apiVersions: ["v1"],
              operations: ["CREATE", "UPDATE"],
              resources: ["deployments"],
            },
          ],
        },
        mutations: [
          {
            jsonPatch: {
              expression: `[
  JSONPatch{op: "add", path: "/spec/replicas", value: 2},
  JSONPatch{
    op: "add",
    path: "/spec/template/spec/topologySpreadConstraints",
    value: []
  },
  JSONPatch{
    op: "add",
    path: "/spec/template/spec/topologySpreadConstraints/-",
    value: Object.spec.template.spec.topologySpreadConstraints{
      maxSkew: 1,
      topologyKey: "kubernetes.io/hostname",
      whenUnsatisfiable: "ScheduleAnyway",
      labelSelector: Object.spec.template.spec.topologySpreadConstraints.labelSelector{
        matchLabels: {"k8s-app": "kube-dns"}
      }
    }
  }
]`,
            },
            patchType: "JSONPatch",
          },
        ],
        reinvocationPolicy: "Never",
      },
    },
    {
      apiVersion: "admissionregistration.k8s.io/v1",
      kind: "MutatingAdmissionPolicyBinding",
      metadata: { name: "homelab-coredns-ha" },
      spec: { policyName: "homelab-coredns-ha" },
    },
    {
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: { name: "coredns", namespace: "kube-system" },
      spec: {
        minAvailable: 1,
        selector: { matchLabels: { "k8s-app": "kube-dns" } },
        unhealthyPodEvictionPolicy: "AlwaysAllow",
      },
    },
  ],
  "kustomization.yaml": [kustomization({ resources: ["ha.yaml"] })],
} satisfies ManifestBundle;
