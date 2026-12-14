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
                `${ingress.namespace}/${ingress.name} · ${routeAddress(route)} · backend ${watch === null ? "unknown" : routePort(route, service, watch.servicesStatus)}`
              )
          )
        )
      );
    }
    return h.section
      .class("panel service-routing")
      .attrs({ "aria-labelledby": "service-inbound-routes-title" })
      .children(
        h.h2
          .attrs({ id: "service-inbound-routes-title" })
          .children("Inbound Ingress routes"),
        h.p.children(
          "These are declared host/path backends for this exact namespace and Service. They do not confirm endpoints, proxy health, or network reachability."
        ),
        routeContent
      );
  }
);
