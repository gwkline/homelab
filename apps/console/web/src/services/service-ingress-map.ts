import type { ServicesWatch } from "@homelab/api/services";
import { Status } from "@homelab/design/Status";

import { AppRoute } from "../registry/routes.ts";
import { serviceReadiness } from "./service-readiness.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import type { ServiceRoute } from "./services-routing.ts";
import {
  emptyIngressRoutesText,
  ingressBackendState,
  routeAddress,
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

const maxInstances = 3;

const Instances = Page.fragment(
  (h, watch: ServicesWatch, trace: ReturnType<typeof traceOf>) => {
    const { observed, readiness, service } = trace;
    const pods =
      service &&
      watch.servicesStatus === "live" &&
      watch.podsStatus === "live" &&
      Object.keys(service.selector).length > 0
        ? (observed?.pods ?? [])
        : [];
    return h.li.children(
      service
        ? Status(h, readiness.kind, readiness.label)
        : h.span.children("Instances not evaluated"),
      pods.length
        ? h.div.class("route-instances").children(
            ...pods.slice(0, maxInstances).map(({ name, namespace }) =>
              h.a
                .key(name)
                .attrs({
                  href: AppRoute.Pod.href({ params: { name, namespace } }),
                })
                .children(name)
            ),
            service && pods.length > maxInstances
              ? h.a
                  .attrs({
                    href: AppRoute.Service.href({
                      params: {
                        name: service.name,
                        namespace: service.namespace,
                      },
                    }),
                  })
                  .children(`${pods.length - maxInstances} more`)
              : null
          )
        : null
    );
  }
);

const Branch = Page.fragment(
  (
    h,
    watch: ServicesWatch,
    trace: ReturnType<typeof traceOf>,
    selected: boolean
  ) => {
    const {
      entry: { ingress, route },
      port,
      readiness,
      service,
      warning,
    } = trace;
    const target = `${ingress.namespace}/${route.service}`;
    const serviceHref =
      service &&
      AppRoute.Service.href({
        params: { name: service.name, namespace: service.namespace },
      });
    return h.li
      .key(routeIdentityOf(trace.entry))
      .class("route-branch")
      .attrs({
        "data-selected": selected ? "true" : "false",
        "data-warning": warning ? "true" : "false",
      })
      .children(
        h.ol
          .attrs({
            "aria-current": selected ? "true" : "false",
            "aria-label": `Route ${routeAddress(route)}`,
          })
          .children(
            h.li.children(
              h.strong.children(route.path ?? "Default backend"),
              h.span.children(route.pathType ?? "Default rule"),
              warning && !(service && warning === readiness.label)
                ? h.strong.class("route-flag").children(warning)
                : null
            ),
            h.li.children(
              serviceHref
                ? h.a.attrs({ href: serviceHref }).children(target)
                : h.strong.children(target),
              port ? h.span.children(port) : null
            ),
            Instances(h, watch, trace)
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
    const hosts = Map.groupBy(
      traces,
      ({ entry: { ingress, route } }) =>
        `${route.host ?? ""}|${ingress.namespace}/${ingress.name}`
    );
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
          : h.ul.class("route-map").children(
              ...[...hosts].map(([key, group]) => {
                const [first] = group;
                return h.li
                  .key(key)
                  .class("route-host")
                  .children(
                    h.div
                      .class("route-host-node")
                      .children(
                        h.strong.children(
                          first?.entry.route.host ?? "Any host"
                        ),
                        h.span.children(
                          `Ingress ${first?.entry.ingress.namespace}/${first?.entry.ingress.name}`
                        )
                      ),
                    h.ul.children(
                      ...group.map((trace) =>
                        Branch(
                          h,
                          watch,
                          trace,
                          routeIdentityOf(trace.entry) === selected
                        )
                      )
                    )
                  );
              })
            )
      );
  }
);
