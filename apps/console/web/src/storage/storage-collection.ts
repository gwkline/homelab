import type { StorageSnapshot } from "@homelab/api/storage";

import type { AppRoute } from "../registry/routes.ts";
import {
  filterVolumes,
  pageCountOf,
  pageNumberOf,
  pageSizeOf,
  sortVolumes,
  StorageMessage,
  StoragePageDef,
} from "./storage-page-def.ts";
import { VolumeRows } from "./volume-rows.ts";

const stateMessage: Record<StorageSnapshot["state"], string> = {
  available: "Live metrics snapshot",
  denied: "Metrics access denied",
  empty: "Metrics answered, but no observed volume series were returned.",
  failed: "Metrics response failed validation.",
  partial: "Some volume readings are missing or failed.",
  unavailable: "Metrics service unavailable.",
};

type StorageRouteValue = Extract<
  typeof AppRoute.Type,
  { readonly _tag: "Storage" }
>;

export const StorageStatus = StoragePageDef.fragment(
  (
    h,
    props: {
      readonly snapshot: StorageSnapshot | null;
      readonly transport: "connecting" | "down" | "live";
    }
  ) => {
    const { snapshot, transport } = props;
    let note: string;
    let alert: string | undefined;
    let empty: string | undefined;
    if (snapshot === null) {
      note =
        transport === "connecting"
          ? "Connecting to metrics…"
          : "Metrics snapshot unavailable.";
      if (transport === "down") {
        alert =
          "No storage snapshot is available. Retry by reloading this page.";
      }
    } else {
      note =
        transport === "down"
          ? `Stale snapshot · last query ${snapshot.queriedAt}`
          : `${stateMessage[snapshot.state]} · queried ${snapshot.queriedAt}`;
      if (
        snapshot.state === "denied" ||
        snapshot.state === "unavailable" ||
        snapshot.state === "failed"
      ) {
        alert = stateMessage[snapshot.state];
      }
      if (snapshot.state === "empty") {
        empty =
          "No observed volume series. A claim without a mounted pod may not emit kubelet volume statistics.";
      }
    }
    return h.div
      .class("storage-status-block")
      .children(
        h.p.attrs({ role: "status" }).class("storage-freshness").children(note),
        alert === undefined
          ? null
          : h.p.attrs({ role: "alert" }).class("storage-state").children(alert),
        empty === undefined
          ? null
          : h.p.attrs({ role: "status" }).class("storage-empty").children(empty)
      );
  }
);

export const StorageCollection = StoragePageDef.fragment(
  (
    h,
    props: {
      readonly machines: ReadonlySet<string>;
      readonly route: StorageRouteValue;
      readonly snapshot: StorageSnapshot;
    }
  ) => {
    const { machines, route, snapshot } = props;
    const filtered = filterVolumes(snapshot.volumes, route.search.filter ?? "");
    const sort = route.search.sort ?? "utilization";
    const dir = route.search.dir ?? "desc";
    const ordered = sortVolumes(filtered, sort, dir);
    const size = pageSizeOf(route.search.pageSize);
    const pageCount = pageCountOf(ordered.length, size);
    const page = Math.min(pageNumberOf(route.search.page), pageCount);
    const visible = ordered.slice((page - 1) * size, page * size);
    const columns = [
      ["utilization", "Closest to full"],
      ["growth", "24h growth"],
      ["used", "Used"],
      ["available", "Available"],
      ["capacity", "Capacity"],
      ["namespace", "Namespace"],
      ["claim", "Claim"],
    ] as const;
    return h.div.class("storage-results").children(
      h.div
        .class("storage-sort")
        .attrs({ "aria-label": "Sort observed volumes", role: "group" })
        .children(
          ...columns.map(([column, label]) => {
            let suffix = "";
            if (sort === column) {
              suffix = dir === "asc" ? " ↑" : " ↓";
            }
            return h.button
              .attrs({
                "aria-label": `Sort by ${label}`,
                "aria-pressed": sort === column ? "true" : "false",
                type: "button",
              })
              .on("click", StorageMessage.PickedSort({ column }))
              .children(label, suffix);
          })
        ),
      filtered.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children("No observed claims match this filter.")
        : VolumeRows(h, {
            machines,
            selectedClaim: route.search.claim,
            selectedNamespace: route.search.namespace,
            volumes: visible,
          }),
      h.div.class("storage-pagination").children(
        h.label.class("storage-page-size").children(
          "Rows per page ",
          h.select
            .attrs({ "aria-label": "Rows per page" })
            .value(String(size))
            .on("change", ({ value }) => {
              const pageSize = (["10", "25", "50", "100"] as const).find(
                (candidate) => candidate === value
              );
              return StorageMessage.ChangePageSize({
                value: pageSize ?? "25",
              });
            })
            .children(
              ...(["10", "25", "50", "100"] as const).map((value) =>
                h.option.attrs({ value }).children(value)
              )
            )
        ),
        h.span
          .attrs({ role: "status" })
          .children(
            `${ordered.length === 0 ? 0 : (page - 1) * size + 1}–${Math.min(page * size, ordered.length)} of ${ordered.length}`
          ),
        h.button
          .attrs({
            "aria-label": "Previous page",
            disabled: page <= 1 ? "disabled" : undefined,
            type: "button",
          })
          .on("click", StorageMessage.ChangePage({ page: page - 1 }))
          .children("Previous"),
        h.button
          .attrs({
            "aria-label": "Next page",
            disabled: page >= pageCount ? "disabled" : undefined,
            type: "button",
          })
          .on("click", StorageMessage.ChangePage({ page: page + 1 }))
          .children("Next")
      )
    );
  }
);
