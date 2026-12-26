import { PageLayout } from "@homelab/design/PageLayout";
import { Command, Component, Router } from "effect/ui";

import { readQuery, readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { BackupStatusPanel } from "./backup-status.ts";
import { StorageQueries } from "./queries.ts";
import { StorageCollection, StorageStatus } from "./storage-collection.ts";
import { StorageFilters } from "./storage-filters.ts";
import { StorageMessage, StoragePageDef } from "./storage-page-def.ts";
import { VolumeHistory } from "./volume-history.ts";
import { VolumeMap } from "./volume-map.ts";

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
    ChangeMap: ($, { growth }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              map: growth ? "growth" : undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ChangeNamespace: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              backNamespace: undefined,
              backNode: undefined,
              claim: undefined,
              namespace: value || undefined,
              page: undefined,
              returnTo: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    ChangeNode: ($, { value }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              backNode: route.search.claim ? value || undefined : undefined,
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
              backNamespace: undefined,
              backNode: undefined,
              claim: undefined,
              namespace: route.search.backNamespace,
              node: route.search.backNode,
              returnTo: undefined,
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
      const ascending =
        (route.search.sort ?? "growth") === column
          ? route.search.dir !== "asc"
          : column === "claim" || column === "namespace";
      const dir = ascending ? "asc" : "desc";
      return $.run(
        Router.patchSearch(AppRoute, route, {
          dir,
          page: undefined,
          sort: column,
        }).pipe(Command.asNoop)
      );
    },
    ResetFilters: ($) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              backNamespace: undefined,
              backNode: undefined,
              claim: undefined,
              filter: undefined,
              namespace: undefined,
              node: undefined,
              page: undefined,
              returnTo: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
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
    return PageLayout(h, {
      actions: h.div.class("storage-insight-controls").children(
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
        )
      ),
      body: h.div.class("storage-page").children(
        StorageStatus(h, {
          snapshot,
          transport: transportOf(reading.state),
        }),
        BackupStatusPanel(h),
        !selected && snapshot
          ? VolumeMap(
              h,
              route,
              snapshot,
              trends,
              transportOf(trendReading.state)
            )
          : null,
        selected
          ? VolumeHistory(
              h,
              snapshot,
              trendReading.state === "live" ? trends : null,
              route.search.claim,
              route.search.namespace,
              route.search.node,
              route.search.range ?? "24h",
              model.historyHoverAt,
              (at) => StorageMessage.HoveredHistory({ at })
            )
          : null,
        h.children.localDisk({
          fallback: () =>
            h.p.attr("role", "status").children("Loading host storage status…"),
        }),
        h.h2.attrs({ id: "storage-volumes" }).children("Application volumes"),
        h.p
          .class("storage-freshness")
          .children(
            "Space reported by app volumes, not total machine storage. Several can share one physical disk."
          ),
        StorageFilters(h, route, snapshot),
        snapshot === null
          ? null
          : StorageCollection(h, {
              machines: new Set(
                (machines?.machines ?? []).map(({ name }) => name)
              ),
              route,
              snapshot,
              trendStatus: transportOf(trendReading.state),
              trends,
            })
      ),
      layout: "dashboard",
      title: "Storage",
    });
  },
});

export const StoragePageLive = StoragePage.pipe(
  Component.provide(StorageQueries)
);
