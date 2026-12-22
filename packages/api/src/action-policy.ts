import type { ConsoleAction } from "./actions.ts";

const appNamespaces = new Set(["agents", "work"]);
const operationsNamespace = "sandbox";
const factoryName = (name: string) => name.startsWith("factory-");

export const requiresName = (action: ConsoleAction) =>
  action._tag === "DeletePod" ||
  (action._tag === "Scale" && action.replicas === 0);

export const isConfirmed = (action: ConsoleAction) =>
  requiresName(action)
    ? action.confirmation === action.target.name
    : action.confirmation === true;

export const canRestart = (paused: unknown, strategy?: unknown) =>
  paused !== true && strategy !== "OnDelete";

export const isEligible = (action: ConsoleAction) => {
  const { name, namespace } = action.target;
  if (name === "console" || name.startsWith("console-") || factoryName(name)) {
    return false;
  }
  if (action._tag === "Restart" || action._tag === "Scale") {
    return appNamespaces.has(namespace);
  }
  if (action._tag === "DeletePod") {
    return appNamespaces.has(namespace) || namespace === operationsNamespace;
  }
  return namespace === operationsNamespace;
};
