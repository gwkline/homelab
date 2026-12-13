import { PageHeader } from "@homelab/design/PageHeader";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "../services/queries.ts";
import { ServicesClientLive } from "../services/services-client.ts";
import {
  isNamespaceColumn,
  namespaceColumns,
  namespaceMatches,
  namespaceRows,
  compareNamespaceRows,
} from "./namespace-data.ts";
import { NamespacesClientLive } from "./namespaces-client.ts";
import { WatchNamespaces } from "./queries.ts";

import "./namespaces.css";

const ariaSortOf = (active: boolean, direction: number) => {
  if (!active) {
    return "none";
  }
  return direction > 0 ? "ascending" : "descending";
};
const Def = Html.component({
  message: UiSchema.TaggedEnum({
    Changed: {
      dir: Schema.optional(Schema.Literals(["asc", "desc"])),
      filter: Schema.optional(Schema.String),
      phase: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "phase",
          "labels",
          "pods",
          "services",
          "ready",
          "pending",
          "failed",
          "restarts",
        ])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "NamespacesPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    namespaces: { args: () => ({}), query: WatchNamespaces },
    pods: { args: () => ({}), query: WatchPods },
    services: { args: () => ({}), query: WatchServices },
  },
});
const Page = Def.make({
  init: () => ({ version: 0 }),
  update: {
    Changed: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Namespaces") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { ...route.search, ...next },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
  },
  // oxlint-disable complexity -- the page merges independent source states. // slop: namespace, Pod, and Service availability share list/detail rendering.
  view: (h) => {
    const { route } = h.props;
    const inventory = readStream(h.queries.namespaces);
    const podRead = readStream(h.queries.pods);
    const serviceRead = readStream(h.queries.services);
    const detail = route._tag === "Namespace";
    const name = detail ? route.params.namespace : "";
    const header = PageHeader(h, {
      breadcrumbs: [
        { label: "Infrastructure" },
        ...(detail
          ? [{ href: AppRoute.Namespaces.href(), label: "Namespaces" }]
          : []),
      ],
      title: detail ? name : "Namespaces",
    });
    if (inventory.data === null || inventory.data.lastUpdatedAt === null) {
      let initialText: string;
      if (inventory.state === "denied") {
        initialText =
          "Namespace access denied. Retry after access is restored.";
      } else if (inventory.state === "down") {
        initialText = "Namespace inventory is unavailable. Retry the watch.";
      } else {
        initialText = "Loading namespace inventory…";
      }
      return h.section
        .class("page namespaces-page")
        .children(
          header,
          h.p
            .attrs({ role: inventory.state === "denied" ? "alert" : "status" })
            .children(initialText),
          inventory.state === "denied" || inventory.state === "down"
            ? h.a.attrs({ href: globalThis.location.href }).children(" Retry")
            : null
        );
    }
    const rows = namespaceRows(
      inventory.data.namespaces,
      podRead.data?.lastUpdatedAt ? podRead.data.pods : null,
      serviceRead.data?.servicesStatus === "live" ||
        serviceRead.data?.servicesStatus === "reconnecting"
        ? serviceRead.data.services
        : null
    );
    const found = rows.find((row) => row.name === name);
    if (detail) {
      const body =
        found === undefined
          ? h.p
              .attrs({ role: "status" })
              .children(
                inventory.data.status === "live" && inventory.state === "live"
                  ? `Namespace ${name} was not found in the current inventory.`
                  : `Namespace ${name} is absent from the last observed inventory; current status is ${inventory.data.status}.`
              )
          : h.div.children(
              h.p.children(`${found.phase} · created ${found.created}`),
              h.dl.children(
                ...Object.entries(found.labels).flatMap(([key, value]) => [
                  h.dt.children(key),
                  h.dd.children(value),
                ])
              ),
              h.p.children(
                `Pods: ${found.pods === null ? "Unavailable" : found.pods} · Services: ${found.services === null ? "Unavailable" : found.services}`
              ),
              h.nav.attrs({ "aria-label": `Resources in ${name}` }).children(
                h.a
                  .attrs({
                    href: AppRoute.Pods.href({ search: { namespace: name } }),
                  })
                  .children("Browse pods"),
                " · ",
                h.a
                  .attrs({
                    href: AppRoute.Services.href({
                      search: { namespace: name },
                    }),
                  })
                  .children("Browse services")
              )
            );
      return h.section
        .class("page namespaces-page")
        .children(
          header,
          h.p
            .attrs({ role: "status" })
            .children(
              `Namespace inventory ${inventory.data.status}; observed ${inventory.data.lastUpdatedAt}. Pod and Service counts reflect their own feed availability.`
            ),
          body
        );
    }
    const search = route._tag === "Namespaces" ? route.search : {};
    const phase = search.phase ?? "";
    const requestedSort = search.sort ?? "name";
    const sort = isNamespaceColumn(requestedSort) ? requestedSort : "name";
    const direction = search.dir === "desc" ? -1 : 1;
    const visible = rows
      .filter((row) => namespaceMatches(row, search.filter ?? "", phase))
      .toSorted((a, b) => compareNamespaceRows(a, b, sort, direction));
    return h.section.class("page namespaces-page").children(
      header,
      h.p
        .attrs({ role: "status" })
        .children(
          `${inventory.data.namespaces.length} namespaces · ${inventory.data.status}${inventory.state === "down" || inventory.data.status !== "live" ? " · last observed inventory" : ""}`
        ),
      h.label.children(
        h.span.children("Search name or label"),
        h.input
          .attrs({ type: "search", value: search.filter ?? "" })
          .on("input", ({ value }) => ({
            _tag: "Changed" as const,
            filter: value || undefined,
          }))
      ),
      h.label.children(
        h.span.children("Phase"),
        h.select
          .attrs({ value: phase })
          .on("change", ({ value }) => ({
            _tag: "Changed" as const,
            phase: value || undefined,
          }))
          .children(
            h.option.attrs({ value: "" }).children("All phases"),
            h.option.attrs({ value: "Active" }).children("Active"),
            h.option.attrs({ value: "Terminating" }).children("Terminating")
          )
      ),
      visible.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children(
              rows.length
                ? "No namespaces match these filters."
                : "No namespaces are present in the observed inventory."
            )
        : h.div.class("namespaces-table-wrap").children(
            h.table
              .attrs({ "aria-label": "Kubernetes namespace inventory" })
              .children(
                h.thead.children(
                  h.tr.children(
                    ...namespaceColumns.map((column) =>
                      h.th
                        .attrs({
                          "aria-sort": ariaSortOf(sort === column, direction),
                          scope: "col",
                        })
                        .children(
                          h.button
                            .attrs({ type: "button" })
                            .on("click", () => ({
                              _tag: "Changed" as const,
                              dir:
                                sort === column && direction > 0
                                  ? ("desc" as const)
                                  : ("asc" as const),
                              sort: column,
                            }))
                            .children(column)
                        )
                    )
                  )
                ),
                h.tbody.children(
                  ...visible.map((row) =>
                    h.tr.key(row.name).children(
                      h.th.attrs({ scope: "row" }).children(
                        h.a
                          .attrs({
                            href: AppRoute.Namespace.href({
                              params: { namespace: row.name },
                            }),
                          })
                          .children(row.name)
                      ),
                      h.td.attrs({ "data-label": "Phase" }).children(row.phase),
                      h.td
                        .attrs({ "data-label": "Pods" })
                        .children(
                          row.pods === null ? "Unavailable" : String(row.pods)
                        ),
                      h.td
                        .attrs({ "data-label": "Services" })
                        .children(
                          row.services === null
                            ? "Unavailable"
                            : String(row.services)
                        )
                    )
                  )
                )
              )
          )
    );
  },
});
export const NamespacesPageLive = Page.pipe(
  Component.provide(
    WatchNamespaces.layer.pipe(Layer.provide(NamespacesClientLive))
  ),
  Component.provide(WatchServices.layer.pipe(Layer.provide(ServicesClientLive)))
);
