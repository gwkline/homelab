import type { AppModule, ManifestModule } from "./modules.ts";
import type { KubeObject } from "./objects.ts";

type Base = ManifestModule["base"];
type TargetKinds = Partial<Record<Base, readonly string[]>>;

// Preserve the order used by the deployer's diff and rollout reporting.
// oxlint-disable-next-line sort-keys
export const deployerTargets = {
  "deploy/namespaces/base": ["Namespace"],
  "deploy/deployer/base": [
    "ServiceAccount",
    "Role",
    "RoleBinding",
    "ClusterRole",
    "ClusterRoleBinding",
    "CronJob",
  ],
  "deploy/hermes/base": ["StatefulSet"],
  "deploy/knowledge/base": [
    "Deployment",
    "NetworkPolicy",
    "CronJob",
    "ExternalSecret",
  ],
  "deploy/personal-knowledge/base": [
    "CronJob",
    "NetworkPolicy",
    "ExternalSecret",
  ],
  "deploy/cliproxyapi/base": [
    "ConfigMap",
    "Deployment",
    "PersistentVolumeClaim",
    "Service",
    "Ingress",
    "ExternalSecret",
    "NetworkPolicy",
  ],
  "deploy/console/base": ["Deployment"],
  "deploy/t3code/base": ["StatefulSet", "NetworkPolicy"],
  "deploy/t3code-desktop/base": ["StatefulSet", "ConfigMap", "NetworkPolicy"],
  "deploy/work-t3code/base": ["StatefulSet"],
  "deploy/work-t3code-desktop/base": ["StatefulSet", "ConfigMap"],
  // The Deployment mounts its API code from a hashed ConfigMap, so both ship.
  "deploy/email-classifier/base": ["Deployment", "NetworkPolicy", "ConfigMap"],
} satisfies TargetKinds;

export const isDeployerTarget = (
  module: AppModule<unknown, unknown>,
  { kind }: KubeObject
) => {
  const targets: TargetKinds = deployerTargets;
  return "base" in module && (targets[module.base]?.includes(kind) ?? false);
};
