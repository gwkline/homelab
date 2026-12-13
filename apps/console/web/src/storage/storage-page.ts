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

const StoragePage = StoragePageDef.make({
  init: () => ({ historyHoverAt: null }),
  update: {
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
    ClearSelection: ($) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, {
              claim: undefined,
              namespace: undefined,
            }).pipe(Command.asNoop)
          )
        : $.model;
    },
    HoveredHistory: ($, { at }) => $.evolve({ historyHoverAt: at }),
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
    SelectedVolume: ($, { claim, namespace }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, { claim, namespace }).pipe(
              Command.asNoop
            )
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
    const selected =
      route.search.claim !== undefined && route.search.namespace !== undefined;
    return h.section
      .attrs({ "aria-label": "Storage" })
      .class("page", "storage-page")
      .children(
        h.children.savedViews(),
        PageHeader(h, {
          title: "Storage",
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
          search: route.search.filter ?? "",
        }),
        h.p
          .class("storage-scope")
          .children(
            "Observed kubelet volume statistics only. Used, available and capacity are reported readings; this page does not measure directory usage or physical SSD totals. Local-path may report the same node filesystem for multiple claims, so readings remain separate and are never added."
          ),
        StorageStatus(h, {
          snapshot,
          transport:
            reading.state === "connecting" || reading.state === "down"
              ? reading.state
              : "live",
        }),
        snapshot === null
          ? null
          : StorageCollection(h, {
              machines: machineSetOf(machines ?? undefined),
              route,
              snapshot,
            }),
        selected
          ? VolumeHistory(
              h,
              snapshot,
              route.search.claim,
              route.search.namespace,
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
