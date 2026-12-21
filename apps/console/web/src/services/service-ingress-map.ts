import type { ServicesWatch } from "@homelab/api/services";
import { Status } from "@homelab/design/Status";

import { AppRoute } from "../registry/routes.ts";
import { serviceReadiness } from "./service-readiness.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import type { ServiceRoute } from "./services-routing.ts";
import {
  emptyIngressRoutesText,
  ingressBackendState,
  routeIdentityOf,
  routeMappingAvailability,
  routePort,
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
  const observed = watch.services.find((item) => item.service === service);
  const readiness = serviceReadiness(watch, observed);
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
  if (!warning && readiness.kind === "warn") {
    warning = readiness.label;
  }
  return { entry, observed, port, readiness, service, warning };
};

const Trace = Page.fragment(
  (h, watch: ServicesWatch, trace: ReturnType<typeof traceOf>) => {
    const {
      entry: { ingress, route },
      port,
      service,
      warning,
    } = trace;
    const { observed, readiness } = trace;
    const pods = observed?.pods ?? [];
    const matches =
      service &&
      watch.servicesStatus === "live" &&
      watch.podsStatus === "live" &&
      Object.keys(service.selector).length > 0;
    const instanceLink = ({ name, namespace }: (typeof pods)[number]) =>
      h.a
        .attrs({ href: AppRoute.Pod.href({ params: { name, namespace } }) })
        .children(name);
    const single = matches && pods.length === 1 ? pods[0] : undefined;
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
            ? Status(h, readiness.kind, readiness.label)
            : h.strong.children("Not evaluated"),
          single ? instanceLink(single) : null
        )
      ),
      h.details.children(
        h.summary.children("Route details"),
        h.p.children(`Ingress ${ingress.namespace}/${ingress.name}`),
        matches && pods.length > 1
          ? h.ul.children(
              ...pods.map((pod) =>
                h.li.key(pod.name).children(instanceLink(pod))
              )
            )
          : null
      )
    );
  }
);

const emptyRoutes = (
  watch: ServicesWatch,
  total: number,
  complete: boolean
) => {
  if (!total) {
    return watch.ingresses.some((i) => i.routes.length)
      ? "No matching routes."
      : emptyIngressRoutesText(watch.ingressesStatus);
  }
  return complete
    ? "No matching routes need review."
    : "Route checks are incomplete. Show all routes to see the available data.";
};

const RouteFilter = Page.fragment(
  (h, review: boolean, total: number, count: number | null) =>
    h.div
      .class("network-route-filter")
      .attrs({ "aria-label": "Filter incoming routes", role: "group" })
      .children(
        ...[false, true].map((only) => {
          const label = only ? "Needs review" : "All routes";
          const amount = only ? count : total;
          const button = h.button
            .class("button", "button-secondary", "button-sm")
            .attrs({
              "aria-pressed": review === only ? "true" : "false",
              type: "button",
            });
          return (
            only === review
              ? button
              : button.on("click", {
                  _tag: "SearchChanged",
                  review: only ? "needed" : undefined,
                })
          ).children(
            label,
            amount === null ? null : h.span.children(String(amount))
          );
        })
      )
);

export const ServiceIngressRouteMap = Page.fragment(
  (
    h,
    watch: ServicesWatch,
    entries: readonly ServiceRoute[],
    selected: string | undefined,
    review: boolean
  ) => {
    const availability = routeMappingAvailability(
      watch.ingressesStatus,
      watch.servicesStatus
    );
    const traces = entries.map((entry) => traceOf(watch, entry));
    const flagged = traces.filter((trace) => trace.warning);
    const visible = review ? flagged : traces;
    const active =
      selected ?? (visible[0] && routeIdentityOf(visible[0].entry));
    const complete = !availability && watch.podsStatus === "live";
    return h.section
      .class("network-routes")
      .attrs({ "aria-labelledby": "network-routes-title" })
      .children(
        h.div
          .class("network-route-heading")
          .children(
            h.h2
              .attrs({ id: "network-routes-title" })
              .children("Incoming routes"),
            RouteFilter(
              h,
              review,
              traces.length,
              complete ? flagged.length : null
            )
          ),
        h.p.children(
          "Configured paths and matching instances. Traffic and public access haven’t been tested."
        ),
        availability && entries.length > 0
          ? h.p.attrs({ role: "status" }).children(availability)
          : null,
        visible.length === 0
          ? h.p
              .attrs({ role: "status" })
              .children(emptyRoutes(watch, entries.length, complete))
          : h.div.class("route-list").children(
              ...visible.map((trace) => {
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
