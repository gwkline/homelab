import type { ServicesWatch } from "@homelab/api/services";

import { AppRoute } from "../registry/routes.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import type { ServiceRoute } from "./services-routing.ts";
import {
  emptyIngressRoutesText,
  ingressBackendState,
  routeIdentityOf,
  routeMappingAvailability,
  routePort,
  routePodReadiness,
} from "./services-routing.ts";

const Page = ServicesPageDef;

const traceOf = (watch: ServicesWatch, entry: ServiceRoute) => {
  const { ingress, route } = entry;
  const { state, service } = ingressBackendState(
    watch,
    ingress.namespace,
    route
  );
  const port = service ? routePort(route, service, watch.servicesStatus) : null;
  let warning = "";
  if (state === "unmapped") {
    warning = "No matching service";
  } else if (state === "unknown") {
    warning = "Service unknown";
  } else if (port?.startsWith("Unmapped:")) {
    warning = "Port mismatch";
  } else if (port?.startsWith("Unknown:")) {
    warning = "Port unknown";
  } else if (route.portName === null && route.portNumber === null) {
    warning = "Port unspecified";
  }
  return { entry, port, service, warning };
};

const Trace = Page.fragment(
  (h, watch: ServicesWatch, trace: ReturnType<typeof traceOf>) => {
    const {
      entry: { ingress, route },
      port,
      service,
      warning,
    } = trace;
    const observed = watch.services.find((item) => item.service === service);
    const pods = observed?.pods ?? [];
    const ready = pods.filter(
      (p) =>
        p.phase === "Running" &&
        p.totalContainers > 0 &&
        p.readyContainers === p.totalContainers
    );
    const matches =
      service &&
      watch.podsStatus === "live" &&
      Object.keys(service.selector).length > 0;
    const target = `${ingress.namespace}/${route.service}`;
    return h.div.class("network-trace").children(
      h.ol.attrs({ "aria-label": "Configured route" }).children(
        h.li.children(
          h.span.children("Host and path"),
          h.strong.children(
            route.host ?? "Any host",
            route.path ?? " · Default backend"
          ),
          h.span.children(route.pathType ?? "Default rule")
        ),
        h.li.children(
          h.span.children("Service"),
          service
            ? h.a
                .attrs({
                  href: AppRoute.Service.href({
                    params: {
                      name: service.name,
                      namespace: service.namespace,
                    },
                  }),
                })
                .children(target)
            : h.strong.children(target),
          h.span.children(port ?? warning)
        ),
        h.li.children(
          h.span.children("Matching instances"),
          service
            ? h.strong.children(
                routePodReadiness(
                  service,
                  watch.podsStatus,
                  Boolean(observed),
                  pods.some(
                    (pod) =>
                      pod.readyContainers === null || pod.totalContainers === 0
                  )
                    ? null
                    : ready.length
                )
              )
            : h.strong.children("Not evaluated"),
          matches
            ? h.span.children(
                `${pods.length} matching instance${pods.length === 1 ? "" : "s"}`
              )
            : null
        )
      ),
      h.details.children(
        h.summary.children("Route details"),
        h.p.children(`Ingress ${ingress.namespace}/${ingress.name}`),
        matches
          ? h.ul.children(
              ...pods.map((pod) =>
                h.li.key(pod.name).children(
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
            )
          : null
      )
    );
  }
);

export const ServiceIngressRouteMap = Page.fragment(
  (
    h,
    watch: ServicesWatch,
    entries: readonly ServiceRoute[],
    selected: string | undefined
  ) => {
    const availability = routeMappingAvailability(
      watch.ingressesStatus,
      watch.servicesStatus
    );
    const traces = entries.map((entry) => traceOf(watch, entry));
    const warnings = traces.filter((trace) => trace.warning).length;
    const active = selected ?? (entries[0] && routeIdentityOf(entries[0]));
    return h.section
      .class("network-routes")
      .attrs({ "aria-labelledby": "network-routes-title" })
      .children(
        h.h2.attrs({ id: "network-routes-title" }).children("Incoming routes"),
        h.p.children(
          warnings && !availability
            ? h.strong
                .class("route-warning-count")
                .children(
                  `${warnings} ${warnings === 1 ? "route needs" : "routes need"} review. `
                )
            : null,
          "Configured paths and matching instances. Traffic and public access haven’t been tested."
        ),
        availability && entries.length > 0
          ? h.p.attrs({ role: "status" }).children(availability)
          : null,
        entries.length === 0
          ? h.p
              .attrs({ role: "status" })
              .children(
                watch.ingresses.some((i) => i.routes.length)
                  ? "No matching routes."
                  : emptyIngressRoutesText(watch.ingressesStatus)
              )
          : h.div.class("route-list").children(
              ...traces.map((trace) => {
                const { entry } = trace;
                const { route } = entry;
                const id = routeIdentityOf(entry);
                const expanded = id === active;

                return h.div
                  .key(id)
                  .class("route-entry")
                  .children(
                    h.button
                      .attrs({
                        "aria-expanded": expanded ? "true" : "false",
                        type: "button",
                      })
                      .on("click", {
                        _tag: "SearchChanged",
                        selected: expanded ? "closed" : id,
                      })
                      .children(
                        h.strong.children(route.host ?? "Any host"),
                        h.span.children(route.path ?? "Default backend"),
                        h.span
                          .attrs({
                            "data-warning": trace.warning ? "true" : "false",
                          })
                          .children(trace.warning || route.service)
                      ),
                    expanded ? Trace(h, watch, trace) : null
                  );
              })
            )
      );
  }
);
