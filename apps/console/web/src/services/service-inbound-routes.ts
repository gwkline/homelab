import type { ServicesWatch } from "@homelab/api/services";
import type { Service } from "@homelab/domain/service";

import { AppRoute } from "../registry/routes.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import {
  declaredPort,
  emptyIngressRoutesText,
  inboundRoutesForService,
  routeAddress,
  routeIdentityOf,
  routeMappingAvailability,
  routePort,
} from "./services-routing.ts";

export const ServiceInboundRoutes = ServicesPageDef.fragment(
  (h, watch: ServicesWatch | null, service: Service) => {
    const inboundRoutes =
      watch === null ? [] : inboundRoutesForService(watch, service);
    const note =
      watch === null
        ? null
        : routeMappingAvailability(watch.ingressesStatus, watch.servicesStatus);
    let routeContent;
    if (inboundRoutes.length === 0) {
      let message = "Ingress route state is unknown.";
      if (watch !== null) {
        message = emptyIngressRoutesText(watch.ingressesStatus, true);
      }
      routeContent = h.p.attrs({ role: "status" }).children(message);
    } else {
      const checked = inboundRoutes
        .map((entry) => ({
          ...entry,
          mapped: declaredPort(entry.route, service) !== undefined,
        }))
        .toSorted((a, b) => Number(a.mapped) - Number(b.mapped));
      const count = checked.filter((entry) => entry.mapped).length;
      const total = checked.length;
      routeContent = h.div.children(
        note === null
          ? h.div.class("service-port-summary").children(
              h.strong.children(
                `${count} of ${total} ${total === 1 ? "route maps" : "routes map"} to declared ports`
              ),
              h.div
                .class("service-port-track")
                .attrs({ "aria-hidden": "true" })
                .children(h.span.style({ width: `${(100 * count) / total}%` }))
            )
          : null,
        note === null ? null : h.p.attrs({ role: "status" }).children(note),
        h.ul.children(
          checked.map(({ ingress, route, mapped }, index) =>
            h.li
              .key(`${ingress.namespace}/${ingress.name}/${index}`)
              .attrs({ "data-mismatch": String(note === null && !mapped) })
              .children(
                h.a
                  .attrs({
                    href: AppRoute.Services.href({
                      search: {
                        filter: route.host ?? ingress.name,
                        namespace: ingress.namespace,
                        selected: routeIdentityOf({ ingress, route }),
                      },
                    }),
                  })
                  .children(routeAddress(route)),
                h.span.children(
                  watch === null
                    ? "Unknown port"
                    : routePort(route, service, watch.servicesStatus)
                )
              )
          )
        )
      );
    }
    return h.section
      .class("service-routing")
      .attrs({ "aria-labelledby": "service-inbound-routes-title" })
      .children(
        h.h2
          .attrs({ id: "service-inbound-routes-title" })
          .children("Incoming routes"),
        inboundRoutes.length
          ? h.p.children(
              "Select a path to trace it. Configuration doesn’t confirm connectivity."
            )
          : null,
        routeContent
      );
  }
);
