import type { AppModule } from "./modules.ts";
import type { KubeObject } from "./objects.ts";

type Base = AppModule["base"];

// deploy/deployer/src/deploy.ts applies only these kinds from these bases.
export const deployerTargets: Partial<Record<Base, readonly string[]>> = {
  "deploy/console/base": ["Deployment"],
  "deploy/factory/base": [
    "ConfigMap",
    "CronJob",
    "ExternalSecret",
    "NetworkPolicy",
    "ServiceAccount",
  ],
  "deploy/hermes/base": ["StatefulSet"],
  "deploy/knowledge/base": ["Deployment", "NetworkPolicy"],
  "deploy/t3code-desktop/base": ["StatefulSet"],
  "deploy/t3code/base": ["StatefulSet"],
  "deploy/work-t3code-desktop/base": ["StatefulSet", "ConfigMap"],
  "deploy/work-t3code/base": ["StatefulSet"],
};

export const isDeployerTarget = ({ base }: AppModule, { kind }: KubeObject) =>
  deployerTargets[base]?.includes(kind) ?? false;
