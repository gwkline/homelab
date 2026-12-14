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
                target = h.span.children(
                  "Backend ",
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
                  ` · ${routePort(backend, mapping.service, watch.servicesStatus)}`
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
        h.h2
          .attrs({ id: "services-routing-title" })
          .children("Ingress route map"),
        h.p.children(
          "Declared Ingress host/path backends link to Services in the same namespace. Selector-matched Pods below are observations only; this view does not confirm EndpointSlices, proxy health, or network reachability."
        ),
        availability === null
          ? null
          : h.p.attrs({ role: "status" }).children(availability),
        contents
      );
  }
);
