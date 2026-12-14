import type { ServicesWatch } from "@homelab/api/services";
import type { Service } from "@homelab/domain/service";

import { AppRoute } from "../registry/routes.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import {
  emptyIngressRoutesText,
  ingressBackendState,
  routeAddress,
  routeMappingAvailability,
  routePort,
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
        : h.ul.children(
            routeRows.map(({ backend, ingress }, index) => {
              const mapping = ingressBackendState(
                watch,
                ingress.namespace,
                backend
              );
              let target;
              if (mapping.state === "mapped" && mapping.service !== null) {
                const observed = watch.services.find(
                  ({ service }) =>
                    service.namespace === mapping.service?.namespace &&
                    service.name === mapping.service?.name
                );
                const readyPods =
                  observed?.pods.filter(
                    (pod) =>
                      pod.phase === "Running" &&
                      pod.totalContainers > 0 &&
                      pod.readyContainers === pod.totalContainers
                  ) ?? [];
                let podsSummary: string;
                if (watch.podsStatus !== "live") {
                  podsSummary = ` · Pod readiness ${watch.podsStatus}`;
                } else if (observed === undefined) {
                  podsSummary = " · Matching Pods unavailable";
                } else if (readyPods.length === 0) {
                  podsSummary = " · No ready matching Pods";
                } else {
                  podsSummary = ` · ${readyPods.length} ready matching Pods`;
                }
                const podLinks =
                  watch.podsStatus === "live" && observed !== undefined
                    ? h.span.class("services-route-pods").children(
                        readyPods.map((pod) =>
                          h.a
                            .attrs({
                              href: AppRoute.Pod.href({
                                params: {
                                  name: pod.name,
                                  namespace: pod.namespace,
                                },
                              }),
                            })
                            .children(pod.name)
                        )
                      )
                    : null;
                target = h.span.children(
                  h.a
                    .attrs({
                      href: AppRoute.Service.href({
                        params: {
                          name: mapping.service.name,
                          namespace: mapping.service.namespace,
                        },
                      }),
                    })
                    .children(
                      `${mapping.service.namespace}/${mapping.service.name}`
                    ),
                  `:${routePort(backend, mapping.service, watch.servicesStatus)}`,
                  h.span.class("services-route-pods").children(podsSummary),
                  podLinks
                );
              } else if (mapping.state === "unmapped") {
                target = `Unmapped backend: no observed Service ${ingress.namespace}/${backend.service}.`;
              } else {
                target = `Unknown backend: cannot confirm Service ${ingress.namespace}/${backend.service} while Service data is denied or stale.`;
              }
              return h.li
                .key(`${ingress.namespace}/${ingress.name}/${index}`)
                .children(
                  `${ingress.namespace}/${ingress.name} · ${routeAddress(backend)} · `,
                  target
                );
            })
          );
    return h.section
      .class("panel services-routing-map")
      .attrs({ "aria-labelledby": "services-routing-title" })
      .children(
        h.h2.attrs({ id: "services-routing-title" }).children("Ingress paths"),
        h.p.children(
          "Declared host and path → service port → matching ready Pods. This shows configuration and observed readiness, not network reachability."
        ),
        availability === null
          ? null
          : h.p.attrs({ role: "status" }).children(availability),
        contents
      );
  }
);
