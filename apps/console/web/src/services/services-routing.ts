import type { ServicesWatch } from "@homelab/api/services";
import type { IngressBackend } from "@homelab/domain/ingress";
import type { Service } from "@homelab/domain/service";

export interface ServiceRoute {
  readonly ingress: ServicesWatch["ingresses"][number]["ingress"];
  readonly route: IngressBackend;
}

export const routesToService = (
  service: Service,
  ingresses: ServicesWatch["ingresses"]
): readonly ServiceRoute[] =>
  ingresses.flatMap(({ ingress, routes }) =>
    ingress.namespace === service.namespace
      ? routes
          .filter((route) => route.service === service.name)
          .map((route) => ({ ingress, route }))
      : []
  );

export const routeAddress = (route: IngressBackend): string => {
  const { host: rawHost, path, pathType } = route;
  const host = rawHost ?? "Any host";
  const displayedPath = path ?? "default backend";
  const displayedType = pathType === null ? "" : ` (${pathType})`;
  return path === null
    ? `${host} · ${displayedPath}${displayedType}`
    : `${host}${displayedPath}${displayedType}`;
};

export const declaredPort = (
  { portName, portNumber }: IngressBackend,
  service: Service
) =>
  service.ports.find((candidate) =>
    portName === null
      ? candidate.port === portNumber
      : candidate.name === portName
  );

const unverified = (status: ServicesWatch["servicesStatus"]) => {
  if (status === "permission-denied") {
    return "denied";
  }
  return status === "unconfirmed" ? "not confirmed live" : "stale";
};

export const routePort = (
  route: IngressBackend,
  service: Service,
  serviceStatus: ServicesWatch["servicesStatus"]
): string => {
  const { portName, portNumber } = route;
  let label = "Ingress backend port not specified";
  if (portName === null && portNumber !== null) {
    label = `port ${portNumber}`;
  }
  if (portName !== null) {
    label = `named port “${portName}”`;
  }
  if (portName === null && portNumber === null) {
    return "Ingress backend port not specified";
  }
  const port = declaredPort(route, service);
  if (port !== undefined) {
    return `${port.name ?? port.port} · ${port.port}/${port.protocol} → ${port.targetPort}`;
  }
  return serviceStatus === "live"
    ? `Unmapped: Service does not declare ${label}`
    : `Unknown: cannot verify ${label} while Service data is ${unverified(serviceStatus)}`;
};

export const routeMappingAvailability = (
  ingressesStatus: ServicesWatch["ingressesStatus"],
  servicesStatus: ServicesWatch["servicesStatus"]
): string | null => {
  if (ingressesStatus === "permission-denied") {
    return "Ingress access denied; host and path routing is unavailable.";
  }
  if (ingressesStatus === "reconnecting") {
    return "Ingress data is stale or reconnecting; showing last observed routes where available.";
  }
  if (servicesStatus === "permission-denied") {
    return "Route destinations can’t be checked against current services.";
  }
  if (servicesStatus === "reconnecting") {
    return "Service data is stale or reconnecting; Ingress backend mappings may be incomplete.";
  }
  if (ingressesStatus === "unconfirmed" || servicesStatus === "unconfirmed") {
    return "Route data is not confirmed live; mappings may be incomplete.";
  }
  return null;
};

export const emptyIngressRoutesText = (
  ingressesStatus: ServicesWatch["ingressesStatus"],
  detail = false
): string => {
  if (ingressesStatus === "permission-denied") {
    return detail
      ? "Ingress access denied; inbound routes are unknown."
      : "Ingress access denied; route mapping is unavailable.";
  }
  if (ingressesStatus === "unconfirmed") {
    return "Ingress data is not confirmed live; no routes have been received for this view.";
  }
  if (ingressesStatus === "reconnecting") {
    return detail
      ? "Ingress data is stale or reconnecting; inbound routes may be incomplete."
      : "Ingress data is stale or reconnecting; no current route inventory is available.";
  }
  return detail
    ? "No observed Ingress backend currently points to this Service."
    : "No Ingress backend routes are currently observed.";
};

export const inboundRoutesForService = (
  watch: ServicesWatch,
  service: Service
) => routesToService(service, watch.ingresses);

export const ingressBackendState = (
  watch: ServicesWatch,
  ingressNamespace: string,
  route: IngressBackend
): {
  readonly service: Service | null;
  readonly state: "mapped" | "unmapped" | "unknown";
} => {
  const service = watch.services.find(
    (entry) =>
      entry.service.namespace === ingressNamespace &&
      entry.service.name === route.service
  )?.service;
  if (service === undefined) {
    return {
      service: null,
      state: watch.servicesStatus === "live" ? "unmapped" : "unknown",
    };
  }
  return { service, state: "mapped" };
};

// Keep the selected path stable when a watch reorders its entries.
export const routeIdentityOf = ({ ingress, route }: ServiceRoute) =>
  JSON.stringify([
    ingress.namespace,
    ingress.name,
    route.host,
    route.path,
    route.pathType,
    route.service,
    route.portName,
    route.portNumber,
  ]);

export const matchingRoutes = (
  watch: ServicesWatch,
  term: string,
  namespace?: string,
  type?: string
) => {
  const entries = watch.ingresses.flatMap(({ ingress, routes }) =>
    routes.map((route) => ({ ingress, route }))
  );
  const unique = new Map(
    entries.map((entry) => [routeIdentityOf(entry), entry])
  );
  return [...unique.values()].filter(
    ({ ingress, route }) =>
      (!namespace || ingress.namespace === namespace) &&
      (!type ||
        ingressBackendState(watch, ingress.namespace, route).service?.type ===
          type) &&
      [
        route.host,
        route.path,
        route.service,
        ingress.namespace,
        ingress.name,
      ].some((value) => value?.toLocaleLowerCase().includes(term))
  );
};
