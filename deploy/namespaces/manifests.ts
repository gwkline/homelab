import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const auditAndWarn = {
  "pod-security.kubernetes.io/audit": "restricted",
  "pod-security.kubernetes.io/warn": "restricted",
};
const signatureVerification = { "policy.sigstore.dev/include": "true" };

const namespace = (
  name: string,
  enforce: string,
  labels: Readonly<Record<string, string>> = {}
) =>
  ({
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      labels: {
        "pod-security.kubernetes.io/enforce": enforce,
        "pod-security.kubernetes.io/enforce-version": "latest",
        ...labels,
      },
      name,
    },
  }) as const;

const workloadNamespace = (
  name: string,
  labels: Readonly<Record<string, string>> = {}
) => namespace(name, "restricted", { ...auditAndWarn, ...labels });

const defaultServiceAccount = (name: string) =>
  ({
    apiVersion: "v1",
    automountServiceAccountToken: false,
    kind: "ServiceAccount",
    metadata: { name: "default", namespace: name },
  }) as const;

export const manifests = {
  "default-serviceaccounts.yaml": [
    defaultServiceAccount("agents"),
    defaultServiceAccount("sandbox"),
    defaultServiceAccount("work"),
    defaultServiceAccount("database"),
  ],
  "kustomization.yaml": [
    kustomization({
      resources: [
        "system-namespaces.yaml",
        "namespaces.yaml",
        "default-serviceaccounts.yaml",
      ],
    }),
  ],
  "namespaces.yaml": [
    workloadNamespace("agents", signatureVerification),
    workloadNamespace("sandbox", signatureVerification),
    workloadNamespace("work", signatureVerification),
    workloadNamespace("database"),
    workloadNamespace("email-agent", signatureVerification),
    // hostPath is forbidden under baseline and restricted PSA. nas-backup and
    // the personal Knowledge publisher both mount NAS paths in this namespace.
    namespace("backup", "privileged"),
  ],
  "system-namespaces.yaml": [
    namespace("default", "restricted", auditAndWarn),
    namespace("kube-system", "privileged"),
    namespace("kube-public", "restricted"),
    namespace("kube-node-lease", "restricted"),
    namespace("cosign-system", "baseline", auditAndWarn),
  ],
} satisfies ManifestBundle;
