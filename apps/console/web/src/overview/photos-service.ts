import type { DeploymentInventory } from "@homelab/api/workloads";

type Service = Pick<
  DeploymentInventory,
  | "name"
  | "namespace"
  | "desiredReplicas"
  | "readyReplicas"
  | "generation"
  | "observedGeneration"
>;

const required = ["immich-server", "immich-db", "immich-cache"];

export const photosService = (apps: readonly Service[] | null) => {
  const services =
    apps?.filter(
      (app) => app.namespace === "photos" && required.includes(app.name)
    ) ?? [];
  const current = services.filter(
    (app) => app.observedGeneration === app.generation
  );
  const complete =
    new Set(current.map((app) => app.name)).size === required.length;
  if (complete && current.every((app) => app.desiredReplicas === 0)) {
    return { label: "Photos is paused", urgent: false };
  }
  if (
    current.some((app) => app.desiredReplicas === 0 || app.readyReplicas === 0)
  ) {
    return {
      label: "Photos is not ready. Check Apps.",
      urgent: true,
    };
  }
  if (!complete || current.some((app) => app.readyReplicas === undefined)) {
    return { label: "Service status unknown", urgent: false };
  }
  if (current.some((app) => (app.readyReplicas ?? 0) < app.desiredReplicas)) {
    return { label: "Some Photos services are not ready", urgent: true };
  }
  return { label: "Photos services ready", urgent: false };
};

export const immichHref = (label: string | null | undefined) =>
  label && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)
    ? `https://photos.${label}.ts.net/`
    : null;
