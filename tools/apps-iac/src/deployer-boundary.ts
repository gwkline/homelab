import type { AppModule, ManifestModule } from "./modules.ts";
import type { KubeObject } from "./objects.ts";

type Base = ManifestModule["base"];
type TargetKinds = Partial<Record<Base, readonly string[]>>;

// Preserve the order used by the deployer's diff and rollout reporting.
// oxlint-disable-next-line sort-keys
export const deployerTargets = {
  "deploy/hermes/base": ["StatefulSet"],
  "deploy/knowledge/base": ["Deployment", "NetworkPolicy", "CronJob"],
  "deploy/personal-knowledge/base": ["CronJob", "NetworkPolicy"],
  "deploy/console/base": ["Deployment"],
  "deploy/t3code/base": ["StatefulSet"],
  "deploy/t3code-desktop/base": ["StatefulSet"],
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
