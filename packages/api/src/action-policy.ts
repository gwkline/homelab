import type { ConsoleAction, PvcLookup } from "./actions.ts";

const appNamespaces = new Set(["agents", "work"]);
const operationsNamespace = "sandbox";
const esoNamespaces = new Set([
  "agents",
  "database",
  "sandbox",
  "tailscale",
  "work",
]);
const factoryName = (name: string) => name.startsWith("factory-");

export const requiresName = (action: ConsoleAction) =>
  action._tag === "CleanupPvc" ||
  action._tag === "DeletePod" ||
  action._tag === "RollbackApp" ||
  (action._tag === "Scale" && action.replicas === 0);

export const isConfirmed = (action: ConsoleAction) =>
  requiresName(action)
    ? action.confirmation === action.target.name
    : action.confirmation === true;

export const canRestart = (paused: unknown, strategy?: unknown) =>
  paused !== true && strategy !== "OnDelete";

export const deployerSchedule = {
  name: "deployer",
  namespace: "agents",
} as const;

export const backupStorage = { name: "pg-backup", namespace: "database" };
export const isBackupStorage = ({ name, namespace }: PvcLookup) =>
  name === backupStorage.name && namespace === backupStorage.namespace;

export const isStorageAction = (
  action: ConsoleAction
): action is Extract<
  ConsoleAction,
  { _tag: "CleanupPvc" | "ExpandPvc" | "RunRestoreDrill" | "TriggerBackup" }
> =>
  action._tag === "CleanupPvc" ||
  action._tag === "ExpandPvc" ||
  action._tag === "RunRestoreDrill" ||
  action._tag === "TriggerBackup";

export const isEligible = (action: ConsoleAction) => {
  if (isStorageAction(action)) {
    return isBackupStorage(action.target);
  }
  const { name, namespace } = action.target;
  if (action._tag === "PauseDeployer" || action._tag === "ResumeDeployer") {
    return (
      name === deployerSchedule.name && namespace === deployerSchedule.namespace
    );
  }
  if (name === "console" || name.startsWith("console-") || factoryName(name)) {
    return false;
  }
  if (action._tag === "ResyncExternalSecret") {
    return esoNamespaces.has(namespace);
  }
  if (
    action._tag === "Restart" ||
    action._tag === "Scale" ||
    action._tag === "RollbackApp"
  ) {
    return appNamespaces.has(namespace);
  }
  if (action._tag === "DeletePod") {
    return appNamespaces.has(namespace) || namespace === operationsNamespace;
  }
  return namespace === operationsNamespace;
};
