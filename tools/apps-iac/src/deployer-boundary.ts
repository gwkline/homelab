import type { AppModule } from "./modules.ts";
import type { KubeObject } from "./objects.ts";

type Base = AppModule["base"];

// Preserve the order used by the deployer's diff and rollout reporting.
// oxlint-disable-next-line sort-keys
export const deployerTargets: Partial<Record<Base, readonly string[]>> = {
  "deploy/factory/base": [
    "ConfigMap",
    "CronJob",
    "ExternalSecret",
    "NetworkPolicy",
    "ServiceAccount",
  ],
  "deploy/hermes/base": ["StatefulSet"],
  "deploy/knowledge/base": ["Deployment", "NetworkPolicy"],
  "deploy/console/base": ["Deployment"],
  "deploy/t3code/base": ["StatefulSet"],
  "deploy/t3code-desktop/base": ["StatefulSet"],
  "deploy/work-t3code/base": ["StatefulSet"],
  "deploy/work-t3code-desktop/base": ["StatefulSet", "ConfigMap"],
};

export const isDeployerTarget = ({ base }: AppModule, { kind }: KubeObject) =>
  deployerTargets[base]?.includes(kind) ?? false;
