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

const components = new Map([
  ["immich-server", "Photo server"],
  ["immich-db", "Photo database"],
  ["immich-cache", "Processing queue"],
]);

export const photosService = (apps: readonly Service[] | null) => {
  const services =
    apps?.filter(
      (app) => app.namespace === "photos" && components.has(app.name)
    ) ?? [];
  const current = services.filter(
    (app) => app.observedGeneration === app.generation
  );
  const complete =
    new Set(current.map((app) => app.name)).size === components.size;
  if (complete && current.every((app) => app.desiredReplicas === 0)) {
    return { label: "Photos is paused", urgent: false };
  }
  const unavailable = current.find(
    (app) => app.desiredReplicas === 0 || app.readyReplicas === 0
  );
  const affected =
    unavailable ??
    current.find(
      (app) =>
        app.readyReplicas !== undefined &&
        app.readyReplicas < app.desiredReplicas
    );
  if (affected) {
    const component = components.get(affected.name);
    return {
      app: affected.name,
      label: unavailable
        ? `${component} is not ready`
        : `${component} is below capacity`,
      urgent: true,
    };
  }
  if (!complete || current.some((app) => app.readyReplicas === undefined)) {
    return { label: "Service status unknown", urgent: false };
  }
  return { label: "Photos services ready", urgent: false };
};

export const immichHref = (label: string | null | undefined) =>
  label && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)
    ? `https://photos.${label}.ts.net/`
    : null;
