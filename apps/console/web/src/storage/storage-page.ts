import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageHeader } from "@homelab/design/PageHeader";
import { Command, Component, Router } from "effect/ui";

import { readQuery, readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { StorageQueries } from "./queries.ts";
import { StorageCollection, StorageStatus } from "./storage-collection.ts";
import {
  StorageMessage,
  StoragePageDef,
  machineSetOf,
} from "./storage-page-def.ts";
import { VolumeHistory } from "./volume-history.ts";

import "./storage.css";

const transportOf = (
  state: "connecting" | "denied" | "down" | "live" | "reconnecting"
) => {
  if (state === "connecting") {
    return "connecting" as const;
  }
  if (state === "down") {
    return "down" as const;
  }
  return "live" as const;
};

const StoragePage = StoragePageDef.make({
  init: () => ({ historyHoverAt: null }),
  update: {
    ChangeNamespace: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              claim: undefined,
              namespace: value || undefined,
              node: undefined,
              page: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ChangeNode: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              node: value || undefined,
              page: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ChangePage: ($, { page }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              page: page <= 1 ? undefined : String(page),
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ChangePageSize: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              page: undefined,
              pageSize: value,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ChangeRange: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              page: undefined,
              range: value,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ClearSelection: ($) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              claim: undefined,
              namespace: undefined,
              node: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    HoveredHistory: ($, { at }) => $.evolve({ historyHoverAt: at }),
    LocalDiskPanelChanged: ($) => $.model,
    PickedSort: ($, { column }) => {
      const { route } = $.props;
      if (route._tag !== "Storage") {
        return $.model;
      }
      const dir =
        route.search.sort === column && route.search.dir === "asc"
          ? "desc"
          : "asc";
      return $.run(
        Router.patchSearch(AppRoute, route, {
          dir,
          page: undefined,
          sort: column,
        }).pipe(Command.asNoop)
      );
    },
    SelectedVolume: ($, { claim, namespace, node }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              claim,
              namespace,
              node,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    UpdatedFilter: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              filter: value || undefined,
              page: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
  },
  view: (h, model) => {
    const route =
      h.props.route._tag === "Storage" ? h.props.route : AppRoute.Storage({});
    const reading = readQuery(h.queries.storage);
    const snapshot = reading.data;
    const machines = readStream(h.queries.machines).data;
    const trendReading = readQuery(h.queries.trends);
    const trends = trendReading.data;
    const selected =
      route.search.claim !== undefined && route.search.namespace !== undefined;
    return h.section
      .attrs({ "aria-label": "Storage" })
      .class("page", "storage-page")
      .children(
        PageHeader(h, {
          title: "Storage",
        }),
        h.children.localDisk({
          fallback: () =>
            h.p.attr("role", "status").children("Opening local storage…"),
        }),
        CollectionToolbar(h, {
          active: route.search.filter
            ? [{ id: "search", label: "Search", value: route.search.filter }]
            : [],
          id: "storage-filter",
          label: "Filter volumes",
          onClear: () => StorageMessage.UpdatedFilter({ value: "" }),
          onRemove: () => StorageMessage.UpdatedFilter({ value: "" }),
          onSearch: (value) => StorageMessage.UpdatedFilter({ value }),
          placeholder: "Search namespace or claim…",
          savedViews: h.children.savedViews(),
          search: route.search.filter ?? "",
        }),
        h.div.class("storage-insight-controls").children(
          h.label.children(
            h.span.children("Comparison period"),
            h.select
              .attrs({ "aria-label": "Comparison period" })
              .value(route.search.range ?? "24h")
              .on("change", ({ value }) => {
                const range =
                  (["1h", "6h", "24h", "7d"] as const).find(
                    (item) => item === value
                  ) ?? "24h";
                return StorageMessage.ChangeRange({ value: range });
              })
              .children(
                ...(
                  [
                    ["1h", "Last hour"],
                    ["6h", "Last 6 hours"],
                    ["24h", "Last 24 hours"],
                    ["7d", "Last 7 days"],
                  ] as const
                ).map(([value, label]) =>
                  h.option.attrs({ value }).children(label)
                )
              )
          ),
          snapshot === null
            ? null
            : h.label.children(
                h.span.children("Namespace scope"),
                h.select
                  .attrs({ "aria-label": "Namespace scope" })
                  .value(route.search.namespace ?? "")
                  .on("change", ({ value }) =>
                    StorageMessage.ChangeNamespace({ value })
                  )
                  .children(
                    h.option.attrs({ value: "" }).children("All namespaces"),
                    ...[
                      ...new Set(
                        snapshot.volumes.map((volume) => volume.namespace)
                      ),
                    ]
                      .toSorted()
                      .map((namespace) =>
                        h.option.attrs({ value: namespace }).children(namespace)
                      )
                  )
              ),
          snapshot === null
            ? null
            : h.label.children(
                h.span.children("Node scope"),
                h.select
                  .attrs({ "aria-label": "Node scope" })
                  .value(route.search.node ?? "")
                  .on("change", ({ value }) =>
                    StorageMessage.ChangeNode({ value })
                  )
                  .children(
                    h.option
                      .attrs({ value: "" })
                      .children("All observed nodes"),
                    ...[
                      ...new Set(
                        snapshot.volumes.flatMap((volume) =>
                          volume.observations.flatMap((observation) =>
                            observation.node === null ? [] : [observation.node]
                          )
                        )
                      ),
                    ]
                      .toSorted()
                      .map((node) =>
                        h.option.attrs({ value: node }).children(node)
                      )
                  )
              )
        ),
        h.p
          .class("storage-scope")
          .children(
            "Filesystem pressure observed through kubelet volume statistics. These readings are not per-claim consumption, directory usage, physical SSD totals, or Git worktree size. Local-path may expose shared filesystem growth through multiple claims; keep claim, namespace and node scopes separate and never sum them. The metric has no stable PVC UID, so replacements reusing the same labels cannot be distinguished."
          ),
        StorageStatus(h, {
          snapshot,
          transport: transportOf(reading.state),
        }),
        snapshot === null
          ? null
          : StorageCollection(h, {
              machines: machineSetOf(machines ?? undefined),
              route,
              snapshot,
              trendStatus: transportOf(trendReading.state),
              trends,
            }),
        selected
          ? VolumeHistory(
              h,
              snapshot,
              route.search.claim,
              route.search.namespace,
              route.search.node,
              route.search.range ?? "24h",
              model.historyHoverAt,
              (at) => StorageMessage.HoveredHistory({ at })
            )
          : null
      );
  },
});

export const StoragePageLive = StoragePage.pipe(
  Component.provide(StorageQueries)
);
