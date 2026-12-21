import type { ServicesWatch } from "@homelab/api/services";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageLayout } from "@homelab/design/PageLayout";
import { Status } from "@homelab/design/Status";

import { AppRoute } from "../registry/routes.ts";
import { ServiceIngressRouteMap } from "./service-ingress-map.ts";
import { serviceReadiness } from "./service-readiness.ts";
import {
  addressText,
  declaredPorts,
  emptyResultText,
  freshness,
  podStatusLabel,
  serviceSortColumn,
  serviceSortValue,
} from "./services-format.ts";
import { ServicesPageDef } from "./services-page-def.ts";
import { matchingRoutes } from "./services-routing.ts";

const Page = ServicesPageDef;

const matchesService = (
  service: ServicesWatch["services"][number]["service"],
  namespace: string | undefined,
  type: string | undefined,
  term: string
) =>
  (namespace === undefined || service.namespace === namespace) &&
  (type === undefined || service.type === type) &&
  (term === "" ||
    service.name.toLocaleLowerCase().includes(term) ||
    service.namespace.toLocaleLowerCase().includes(term));

const serviceFeedWarnings = (
  transport: string,
  servicesStatus: ServicesWatch["servicesStatus"],
  podsStatus: ServicesWatch["podsStatus"]
) => {
  const warnings: string[] = [];
  if (transport === "down") {
    warnings.push("Service RPC unavailable · showing last observed data");
  } else if (servicesStatus !== "live") {
    warnings.push(freshness(servicesStatus));
  }
  if (podsStatus !== "live") {
    warnings.push(podStatusLabel(podsStatus));
  }
  return warnings;
};

export const ServiceList = Page.fragment(
  // slop: one fragment owns the service inventory, pod-derived scope, and URL-backed facets.
  (h, watch: ServicesWatch, route: AppRoute, transport: string) => {
    if (route._tag !== "Services") {
      return h.p
        .attrs({ role: "status" })
        .children("Opening service collection…");
    }
    const { search } = route;
    const term = (search.filter ?? "").trim().toLocaleLowerCase();
    const namespaces = [
      ...new Set([
        ...watch.services.map(({ service }) => service.namespace),
        ...watch.ingresses.map(({ ingress }) => ingress.namespace),
      ]),
    ].toSorted();
    const types = [
      ...new Set(watch.services.map(({ service }) => service.type)),
    ].toSorted();
    const routes = matchingRoutes(watch, term, search.namespace, search.type);
    const targets = new Set(
      routes.map(
        ({ ingress, route: backend }) =>
          `${ingress.namespace}/${backend.service}`
      )
    );
    const matched = watch.services.filter(
      ({ service }) =>
        matchesService(service, search.namespace, search.type, term) ||
        targets.has(`${service.namespace}/${service.name}`)
    );
    const sort = search.sort ?? "name";
    const descending = sort.endsWith("-desc");
    const sortColumn = serviceSortColumn(sort);
    const rows = matched.toSorted((a, b) => {
      const left = serviceSortValue(a.service, sortColumn);
      const right = serviceSortValue(b.service, sortColumn);
      return (
        (descending ? -1 : 1) * left.localeCompare(right) ||
        `${a.service.namespace}/${a.service.name}`.localeCompare(
          `${b.service.namespace}/${b.service.name}`
        )
      );
    });
    const feedWarnings = serviceFeedWarnings(
      transport,
      watch.servicesStatus,
      watch.podsStatus
    );
    const direction = descending ? "descending" : "ascending";
    // ui-table: Service rows compare matched pods and port mappings alongside a mobile view.
    const table = h.table.attrs({ "aria-label": "Services" }).children(
      h.thead.children(
        h.tr.children(
          ...(["name", "namespace", "type"] as const).map((column) =>
            h.th
              .attrs({
                "aria-sort": sortColumn === column ? direction : "none",
                scope: "col",
              })
              .children(
                h.button
                  .class("button", "button-ghost", "button-sm")
                  .attrs({ "aria-label": `Sort by ${column}`, type: "button" })
                  .on("click", () => ({
                    _tag: "SearchChanged" as const,
                    sort: sort === column ? `${column}-desc` : column,
                  }))
                  .children(column[0]?.toUpperCase() + column.slice(1))
              )
          ),
          ...["Addresses", "Ports", "Instances"].map((label) =>
            h.th.attrs({ scope: "col" }).children(label)
          )
        )
      ),
      h.tbody.children(
        rows.map((entry) => {
          const { service } = entry;
          const { kind, label } = serviceReadiness(watch, entry);
          return h.tr.key(`${service.namespace}/${service.name}`).children(
            h.th.attrs({ scope: "row" }).children(
              h.a
                .attrs({
                  href: AppRoute.Service.href({
                    params: {
                      name: service.name,
                      namespace: service.namespace,
                    },
                  }),
                })
                .children(service.name)
            ),
            h.td
              .attrs({ "data-label": "Namespace" })
              .children(service.namespace),
            h.td.attrs({ "data-label": "Type" }).children(service.type),
            h.td
              .attrs({ "data-label": "Addresses" })
              .children(addressText(service)),
            h.td
              .attrs({ "data-label": "Ports" })
              .children(declaredPorts(service)),
            h.td
              .attrs({ "data-label": "Instances" })
              .children(Status(h, kind, label))
          );
        })
      )
    );
    return PageLayout(h, {
      body: h.div
        .class("network-body")
        .children(
          feedWarnings.length === 0
            ? null
            : h.p
                .attrs({ role: "status" })
                .class("services-freshness")
                .children(feedWarnings.join(" · ")),
          transport === "down" || watch.servicesStatus !== "live"
            ? h.a.attrs({ href: globalThis.location.href }).children("Retry")
            : null,
          watch.servicesStatus === "permission-denied"
            ? h.details.children(
                h.summary.children("Permission details"),
                h.p.children(
                  "Check the console-reader Service list/watch grant."
                )
              )
            : null,
          ServiceIngressRouteMap(
            h,
            watch,
            routes,
            search.selected,
            search.review === "needed"
          ),
          h.h2.children(
            `Services · ${matched.length} of ${watch.services.length}`
          ),
          rows.length === 0
            ? h.p
                .class("services-empty")
                .attrs({ role: "status" })
                .children(emptyResultText(watch, matched.length))
            : h.div.class("services-table-wrap").children(table)
        ),
      layout: "collection",
      title: "Network",
      toolbar: CollectionToolbar(h, {
        active: [
          ...(search.filter
            ? [{ id: "search", label: "Search", value: search.filter }]
            : []),
          ...(search.namespace
            ? [{ id: "namespace", label: "Namespace", value: search.namespace }]
            : []),
          ...(search.type
            ? [{ id: "type", label: "Type", value: search.type }]
            : []),
        ],
        filters: h.div.class("services-controls").children(
          h.label.children(
            h.span.children("Namespace"),
            h.select
              .attr("data-filter", "namespace")
              .attrs({ "aria-label": "Namespace" })
              .value(search.namespace ?? "")
              .on("change", ({ value }) => ({
                _tag: "SearchChanged" as const,
                namespace: value || undefined,
              }))
              .children(
                h.option.attrs({ value: "" }).children("All namespaces"),
                ...(search.namespace !== undefined &&
                !namespaces.includes(search.namespace)
                  ? [
                      h.option
                        .attrs({ value: search.namespace })
                        .children(search.namespace),
                    ]
                  : []),
                ...namespaces.map((value) =>
                  h.option.attrs({ value }).children(value)
                )
              )
          ),
          h.label.children(
            h.span.children("Type"),
            h.select
              .attr("data-filter", "type")
              .attrs({ "aria-label": "Service type" })
              .value(search.type ?? "")
              .on("change", ({ value }) => ({
                _tag: "SearchChanged" as const,
                type: types.find((type) => type === value),
              }))
              .children(
                h.option.attrs({ value: "" }).children("All types"),
                ...(search.type !== undefined && !types.includes(search.type)
                  ? [
                      h.option
                        .attrs({ value: search.type })
                        .children(search.type),
                    ]
                  : []),
                ...types.map((value) =>
                  h.option.attrs({ value }).children(value)
                )
              )
          )
        ),
        id: "services-filter",
        label: "Search services",
        onClear: () => ({
          _tag: "SearchChanged" as const,
          filter: undefined,
          namespace: undefined,
          review: undefined,
          type: undefined,
        }),
        onRemove: (id) => {
          if (id === "search") {
            return { _tag: "SearchChanged" as const, filter: undefined };
          }
          if (id === "namespace") {
            return { _tag: "SearchChanged" as const, namespace: undefined };
          }
          return { _tag: "SearchChanged" as const, type: undefined };
        },
        onSearch: (value) => ({
          _tag: "SearchChanged" as const,
          filter: value || undefined,
        }),
        placeholder: "Host, path, service or namespace",
        savedViews: h.children.savedViews(),
        search: search.filter ?? "",
      }),
    });
  }
);
