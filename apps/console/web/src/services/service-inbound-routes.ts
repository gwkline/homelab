import type { ServicesWatch } from "@homelab/api/services";
import type { Service } from "@homelab/domain/service";

import { ServicesPageDef } from "./services-page-def.ts";
import {
  emptyIngressRoutesText,
  inboundRoutesForService,
  routeAddress,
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
      routeContent = h.div.children(
        note === null ? null : h.p.attrs({ role: "status" }).children(note),
        h.ul.children(
          inboundRoutes.map(({ ingress, route }, index) =>
            h.li
              .key(`${ingress.namespace}/${ingress.name}/${index}`)
              .children(
                h.strong.children(routeAddress(route)),
                h.span.children(
                  watch === null
                    ? "Unknown port"
                    : routePort(route, service, watch.servicesStatus)
                ),
                h.span.children(ingress.name)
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
        h.p.children(
          "These paths are configured for this service. Public access hasn’t been tested."
        ),
        routeContent
      );
  }
);
