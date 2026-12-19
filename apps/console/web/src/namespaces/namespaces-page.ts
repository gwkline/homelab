// slop: namespace inventory renders three independently available feeds and list/detail states.
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageHeader } from "@homelab/design/PageHeader";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { readStream } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "../services/queries.ts";
import { ServicesClientLive } from "../services/services-client.ts";
import {
  isNamespaceColumn,
  namespaceMatches,
  namespaceRows,
  compareNamespaceRows,
} from "./namespace-data.ts";
import { namespaceInitialMessage } from "./namespace-initial.ts";
import { NamespacesClientLive } from "./namespaces-client.ts";
import { NamespacesTable } from "./namespaces-table.ts";
import { WatchNamespaces } from "./queries.ts";

import "./namespaces.css";

const Def = Html.component({
  children: ($) => ({
    savedViews: savedViewsChild(
      $.props.route._tag === "Namespaces" ? "namespaces" : null,
      $.props.route._tag === "Namespaces" ? $.props.route.search : {}
    ),
  }),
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
      breadcrumbs: detail
        ? [{ href: AppRoute.Namespaces.href(), label: "Namespaces" }]
        : undefined,
      title: detail ? name : "Namespaces",
    });
    if (inventory.data === null || inventory.data.lastUpdatedAt === null) {
      const initialText = namespaceInitialMessage(inventory.state);
      return h.section
        .class("page namespaces-page")
        .children(
          header,
          h.children.savedViews(),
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
              h.p.children(
                `${found.phase} · created ${localTimestamp(found.created)}`
              ),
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
      let inventoryStatus: string;
      if (inventory.state === "down" || inventory.state === "reconnecting") {
        inventoryStatus =
          "Namespace feed reconnecting · showing last observed inventory";
      } else if (inventory.data.status === "live") {
        inventoryStatus = `${inventory.data.namespaces.length} namespaces observed`;
      } else {
        inventoryStatus = `Namespace inventory ${inventory.data.status} · Pod and Service counts may be partial`;
      }
      return h.section
        .class("page namespaces-page")
        .children(
          header,
          h.children.savedViews(),
          h.p.attrs({ role: "status" }).children(inventoryStatus),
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
      CollectionToolbar(h, {
        active: [
          ...(search.filter
            ? [{ id: "search", label: "Search", value: search.filter }]
            : []),
          ...(phase ? [{ id: "phase", label: "Phase", value: phase }] : []),
        ],
        filters: h.label.children(
          h.span.children("Phase"),
          h.select
            .attr("data-filter", "phase")
            .attrs({ "aria-label": "Phase", value: phase })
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
        id: "namespace-filter",
        label: "Search namespaces",
        onClear: () => ({
          _tag: "Changed" as const,
          filter: undefined,
          phase: undefined,
        }),
        onRemove: (id) =>
          id === "search"
            ? { _tag: "Changed" as const, filter: undefined }
            : { _tag: "Changed" as const, phase: undefined },
        onSearch: (value) => ({
          _tag: "Changed" as const,
          filter: value || undefined,
        }),
        placeholder: "Name or label",
        savedViews: h.children.savedViews(),
        search: search.filter ?? "",
      }),
      visible.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children(
              rows.length
                ? "No namespaces match these filters."
                : "No namespaces are present in the observed inventory."
            )
        : NamespacesTable(
            h,
            visible,
            sort,
            direction,
            (column, nextDirection) => ({
              _tag: "Changed" as const,
              dir: nextDirection > 0 ? "asc" : "desc",
              sort: column,
            })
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
