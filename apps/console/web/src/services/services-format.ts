import type { ServicesWatch } from "@homelab/api/services";
import type { Service } from "@homelab/domain/service";

export type ServiceSort =
  | "name"
  | "name-desc"
  | "namespace"
  | "namespace-desc"
  | "type"
  | "type-desc";

export const freshness = (status: ServicesWatch["servicesStatus"]) => {
  switch (status) {
    case "live": {
      return "Live service data · selector-matched pods are observed pods, not confirmed endpoints.";
    }
    case "reconnecting": {
      return "Reconnecting · showing last observed services where available.";
    }
    case "unconfirmed": {
      return "Not confirmed live · showing the latest services received.";
    }
    case "permission-denied": {
      return "Service access denied. Any services shown are from the last update.";
    }
    default: {
      return "Service state unavailable.";
    }
  }
};
export const addressText = (service: Service) => {
  if (service.type === "ExternalName") {
    return service.externalName ?? "External name unavailable";
  }
  const values = [
    ...service.clusterIps.filter((ip) => ip !== "None"),
    ...(service.clusterIps.length === 0 && service.clusterIp !== null
      ? [service.clusterIp]
      : []),
    ...service.externalIps,
    ...service.loadBalancer.flatMap(({ hostname, ip }) =>
      [ip, hostname].filter((value): value is string => value !== null)
    ),
  ];
  const unique = [...new Set(values)];
  if (unique.length > 0) {
    return unique.join(", ");
  }
  if (service.clusterIp === "None") {
    return "Headless · no cluster IP";
  }
  return "No address reported";
};
export const declaredPorts = (service: Service) =>
  service.ports.length === 0
    ? "No ports declared"
    : service.ports
        .map(
          (port) =>
            `${port.name === null ? "" : `${port.name}: `}${port.port}/${port.protocol} → ${port.targetPort}`
        )
        .join(", ");
export const selectorText = (service: Service) => {
  const entries = Object.entries(service.selector);
  return entries.length === 0
    ? "No selector declared"
    : entries.map(([key, value]) => `${key}=${value}`).join(", ");
};

export const missingServiceText = (
  watch: ServicesWatch | null,
  state: string
) => {
  if (watch === null) {
    if (state === "denied") {
      return "Service data access denied.";
    }
    if (state === "down") {
      return "Service data is unavailable.";
    }
    return "Loading observed services…";
  }
  if (watch.servicesStatus === "permission-denied") {
    return "Service access denied; this service is not present in the last observed data.";
  }
  if (watch.servicesStatus === "unconfirmed") {
    return "Service data is not confirmed live; this service is not in the data received so far.";
  }
  if (watch.servicesStatus === "reconnecting") {
    return "Service data is reconnecting; this service is not present in the last observed data.";
  }
  return "This service is not currently observed.";
};

export const serviceNeedsRetry = (watch: ServicesWatch | null, state: string) =>
  watch === null
    ? state === "down" || state === "denied"
    : state === "down" || watch.servicesStatus !== "live";

export const serviceMissingRole = (
  watch: ServicesWatch | null,
  state: string
) => {
  if (watch === null) {
    return state === "denied" ? "alert" : "status";
  }
  return watch.servicesStatus === "permission-denied" ? "alert" : "status";
};

export const selectorMatchMessage = (
  service: Service,
  pods: ServicesWatch["services"][number]["pods"],
  status: ServicesWatch["podsStatus"]
): string | null => {
  if (Object.keys(service.selector).length === 0) {
    return "This service doesn’t select instances directly.";
  }
  if (status === "permission-denied") {
    return "No access to instance data.";
  }
  if (status === "unconfirmed") {
    return "Instance data is not confirmed live. Matches may be incomplete.";
  }
  if (status === "reconnecting") {
    return "Instance updates paused. Matches may be incomplete.";
  }
  if (pods.length === 0) {
    return "No instances in this namespace match the service.";
  }
  return null;
};

export const podStatusLabel = (status: ServicesWatch["podsStatus"]) => {
  if (status === "live") {
    return "Pod selector data live";
  }
  if (status === "permission-denied") {
    return "Pod access denied";
  }
  if (status === "unconfirmed") {
    return "Pod data not confirmed live";
  }
  return "Pod data reconnecting";
};

export const podReadinessText = (
  pod: ServicesWatch["services"][number]["pods"][number]
): string => {
  if (pod.readyContainers === null) {
    return "Container readiness unknown";
  }
  if (pod.totalContainers === 0) {
    return "No containers reported";
  }
  return `${pod.readyContainers} of ${pod.totalContainers} ${pod.totalContainers === 1 ? "container" : "containers"} ready`;
};

const noServicesText = (watch: ServicesWatch) => {
  if (watch.servicesStatus === "permission-denied") {
    return "No saved services are available.";
  }
  if (watch.servicesStatus === "unconfirmed") {
    return "Service data is not confirmed live; no services have been received.";
  }
  if (watch.servicesStatus === "reconnecting") {
    return "Service data reconnecting; no last observed services are available.";
  }
  return "No services are currently observed.";
};

export const emptyResultText = (
  watch: ServicesWatch,
  matchingCount: number
) => {
  if (watch.services.length === 0) {
    return noServicesText(watch);
  }
  if (matchingCount === 0) {
    return "No services match the current search and scope.";
  }
  return "No services are currently observed.";
};

export const serviceSortColumn = (sort: ServiceSort) => {
  if (sort === "name" || sort === "name-desc") {
    return "name";
  }
  if (sort === "namespace" || sort === "namespace-desc") {
    return "namespace";
  }
  return "type";
};

export const serviceSortValue = (
  service: Service,
  sort: ReturnType<typeof serviceSortColumn>
) => {
  if (sort === "type") {
    return service.type;
  }
  if (sort === "namespace") {
    return service.namespace;
  }
  return service.name;
};

export const initialReadText = (state: string) => {
  if (state === "denied") {
    return "Service data access denied.";
  }
  if (state === "down") {
    return "Service data is unavailable. Reload to retry.";
  }
  return "Loading observed services…";
};
