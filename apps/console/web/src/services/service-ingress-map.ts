import type { ServicesWatch } from "@homelab/api/services";
import type { Service } from "@homelab/domain/service";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import {
  emptyIngressRoutesText,
  ingressBackendState,
  routeAddress,
  routeMappingAvailability,
  routePort,
  routePodReadiness,
  routesToService,
} from "./services-routing.ts";

export const ServiceIngressRoutesCell = ServicesPageDef.fragment(
  (h, watch: ServicesWatch, service: Service) => {
    const routes = routesToService(service, watch.ingresses);
    if (routes.length === 0) {
      if (watch.ingressesStatus === "permission-denied") {
        return h.span.children("Ingress access denied");
      }
      if (watch.ingressesStatus === "reconnecting") {
        return h.span.children("Ingress data stale; routes may be incomplete");
      }
      return h.span.children("No observed Ingress route");
    }
    return h.div.children(
      routes.map(({ ingress, route: backend }, index) =>
        h.div
          .key(`${ingress.namespace}/${ingress.name}/${index}`)
          .children(
            `${routeAddress(backend)} · ${routePort(backend, service, watch.servicesStatus)}`
          )
      )
    );
  }
);

const readablePort = (port: string) => {
  if (port.startsWith("Unmapped:")) {
    return "Port mismatch";
  }
  if (port.startsWith("Unknown:")) {
    return "Port unknown";
  }
  if (port === "Ingress backend port not specified") {
    return "Port unspecified";
  }
  return port;
};

type RouteEntry = ServicesWatch["ingresses"][number];
type RouteBackend = RouteEntry["routes"][number];
type RouteIngress = RouteEntry["ingress"];
type RouteMapping = ReturnType<typeof ingressBackendState>;
type ObservedService = ServicesWatch["services"][number] | undefined;
type ReadyPod = NonNullable<ObservedService>["pods"][number];

const isReadyPod = (pod: ReadyPod) =>
  pod.phase === "Running" &&
  pod.totalContainers > 0 &&
  pod.readyContainers === pod.totalContainers;

const routeTarget = <M>(
  h: Html.H<M>,
  mapping: RouteMapping,
  ingress: RouteIngress,
  backend: RouteBackend,
  servicesStatus: ServicesWatch["servicesStatus"]
) => {
  const { service } = mapping;
  if (mapping.state !== "mapped" || service === null) {
    const unmatched = mapping.state === "unmapped";
    return h.div
      .class("services-route-target")
      .children(
        h.div
          .class("services-route-state")
          .children(
            unmatched ? "No matching Service" : "Service unknown",
            h.details.children(
              h.summary.children("Backend details"),
              h.span.children(
                unmatched
                  ? `No observed Service ${ingress.namespace}/${backend.service}.`
                  : `Cannot confirm Service ${ingress.namespace}/${backend.service} while Service data is denied or stale.`
              )
            )
          )
      );
  }
  const portDetail = routePort(backend, service, servicesStatus);
  const port = h.div
    .class("services-route-port")
    .children(
      readablePort(portDetail),
      portDetail.startsWith("Unmapped:") || portDetail.startsWith("Unknown:")
        ? h.details.children(
            h.summary.children("Port details"),
            h.span.children(portDetail)
          )
        : null
    );
  return h.div.class("services-route-target").children(
    h.a
      .attrs({
        href: AppRoute.Service.href({
          params: { name: service.name, namespace: service.namespace },
        }),
      })
      .children(`${service.namespace}/${service.name}`),
    port
  );
};

const routePods = <M>(
  h: Html.H<M>,
  watch: ServicesWatch,
  mapping: RouteMapping,
  observed: ObservedService,
  readyPods: readonly ReadyPod[]
) => {
  const { service } = mapping;
  if (service === null) {
    return "Not evaluated";
  }
  const readiness = routePodReadiness(
    service,
    watch.podsStatus,
    observed !== undefined,
    readyPods.length
  );
  if (readyPods.length === 0) {
    return readiness;
  }
  return h.div.class("services-route-pod-status").children(
    readiness,
    h.span.class("services-route-pods").children(
      readyPods.map((pod) =>
        h.a
          .attrs({
            href: AppRoute.Pod.href({
              params: { name: pod.name, namespace: pod.namespace },
            }),
          })
          .children(pod.name)
      )
    )
  );
};

const routeIdentity = <M>(
  h: Html.H<M>,
  ingress: RouteIngress,
  backend: RouteBackend
) => {
  const path = backend.path ?? "default backend";
  const host = backend.host ?? "Any host";
  return h.th
    .attrs({ "data-label": "Host and path", scope: "row" })
    .children(
      h.div
        .class("services-route-address")
        .children(
          h.strong.children(host),
          h.span.children(path),
          backend.pathType === null
            ? null
            : h.span
                .class("services-route-secondary")
                .children(backend.pathType),
          h.details.children(
            h.summary.children("Ingress"),
            h.span.children(`${ingress.namespace}/${ingress.name}`)
          )
        )
    );
};

const routeRow = <M>(
  h: Html.H<M>,
  watch: ServicesWatch,
  ingress: RouteIngress,
  backend: RouteBackend,
  index: number
) => {
  const mapping = ingressBackendState(watch, ingress.namespace, backend);
  const observed = watch.services.find(
    ({ service }) =>
      service.namespace === mapping.service?.namespace &&
      service.name === mapping.service?.name
  );
  const readyPods = observed?.pods.filter(isReadyPod) ?? [];
  return h.tr
    .key(`${ingress.namespace}/${ingress.name}/${index}`)
    .children(
      routeIdentity(h, ingress, backend),
      h.td
        .attrs({ "data-label": "Service and port" })
        .children(
          routeTarget(h, mapping, ingress, backend, watch.servicesStatus)
        ),
      h.td
        .attrs({ "data-label": "Observed ready Pods" })
        .children(routePods(h, watch, mapping, observed, readyPods))
    );
};

export const ServiceIngressRouteMap = ServicesPageDef.fragment(
  (h, watch: ServicesWatch) => {
    const routeRows = watch.ingresses.flatMap(({ ingress, routes }) =>
      routes.map((backend) => ({ backend, ingress }))
    );
    const availability = routeMappingAvailability(
      watch.ingressesStatus,
      watch.servicesStatus
    );
    const contents =
      routeRows.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children(emptyIngressRoutesText(watch.ingressesStatus))
        : h.table
            .attrs({ "aria-label": "Declared Ingress routes" })
            .children(
              h.thead.children(
                h.tr.children(
                  h.th.attrs({ scope: "col" }).children("Host and path"),
                  h.th.attrs({ scope: "col" }).children("Service and port"),
                  h.th.attrs({ scope: "col" }).children("Observed ready Pods")
                )
              ),
              h.tbody.children(
                routeRows.map(({ backend, ingress }, index) =>
                  routeRow(h, watch, ingress, backend, index)
                )
              )
            );
    return h.section
      .class("panel services-routing-map")
      .attrs({ "aria-labelledby": "services-routing-title" })
      .children(
        h.h2.attrs({ id: "services-routing-title" }).children("Ingress paths"),
        h.details
          .class("services-routing-scope")
          .children(
            h.summary.children("About these routes"),
            h.p.children(
              "These rows show declared configuration and observed Pod readiness. They do not confirm network reachability."
            )
          ),
        availability === null
          ? null
          : h.p
              .class("services-routing-availability")
              .attrs({ role: "status" })
              .children(availability),
        contents
      );
  }
);
