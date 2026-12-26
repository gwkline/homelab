import type { StorageSnapshot, StorageTrends } from "@homelab/api/storage";

import { localTimestamp } from "../data/time.ts";
import type { AppRoute } from "../registry/routes.ts";
import { MachineCapacityHeader } from "./machine-capacity-header.ts";
import {
  groupVolumesByMachine,
  summarizeMachineVolumes,
} from "./machine-volumes.ts";
import { analyzeSharedDisks, volumeKey } from "./shared-disk.ts";
import { trendMessageOf } from "./storage-format.ts";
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

const Page = StoragePageDef;

const stateMessage: Record<StorageSnapshot["state"], string> = {
  available: "Checks every 30 seconds",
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

export const StorageStatus = Page.fragment(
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
        alert = "No storage snapshot is available. Retrying automatically.";
      }
    } else {
      note =
        transport === "down"
          ? `Stale snapshot · last query ${localTimestamp(snapshot.queriedAt)}`
          : `${stateMessage[snapshot.state]} · queried ${localTimestamp(snapshot.queriedAt)}`;
      if (
        snapshot.state === "denied" ||
        snapshot.state === "unavailable" ||
        snapshot.state === "failed"
      ) {
        alert = stateMessage[snapshot.state];
      }
      if (snapshot.state === "empty") {
        empty =
          "Volumes may only report usage while an application is using them.";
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

export const StorageCollection = Page.fragment(
  (
    h,
    props: {
      readonly machines: ReadonlySet<string>;
      readonly route: StorageRouteValue;
      readonly snapshot: StorageSnapshot;
      readonly trends: StorageTrends | null;
      readonly trendStatus: "connecting" | "down" | "live";
    }
  ) => {
    const { machines, route, snapshot, trends, trendStatus } = props;
    const filtered = filterVolumes(
      snapshot.volumes,
      route.search.filter ?? "",
      route.search.namespace,
      route.search.node
    );
    const sort = route.search.sort ?? "growth";
    const dir = route.search.dir ?? "desc";
    const ordered = sortVolumes(
      filtered,
      sort,
      dir,
      trends?.series,
      route.search.node
    ).toSorted(
      (a, b) =>
        Number(b.observations.some(({ node }) => node !== null)) -
        Number(a.observations.some(({ node }) => node !== null))
    );
    const size = pageSizeOf(route.search.pageSize);
    const pageCount = pageCountOf(ordered.length, size);
    const page = Math.min(pageNumberOf(route.search.page), pageCount);
    const visible = ordered.slice((page - 1) * size, page * size);
    const groups = groupVolumesByMachine(visible, route.search.node);
    const matchingByMachine = new Map(
      groupVolumesByMachine(filtered, route.search.node)
    );
    const columns = [
      ["utilization", "Closest to full"],
      ["growth", `${route.search.range ?? "24h"} growth`],
      ["used", "Used"],
      ["available", "Free"],
      ["capacity", "Capacity"],
      ["namespace", "Namespace"],
      ["claim", "Volume name"],
    ] as const;
    const trendMessage = trendMessageOf(trends, trendStatus);
    return h.div.class("storage-results").children(
      h.p
        .attrs({
          role:
            trends?.state === "denied" || trends?.state === "failed"
              ? "alert"
              : "status",
        })
        .class("storage-freshness")
        .children(trendMessage),
      h.div.class("storage-insight-controls", "storage-sort").children(
        h.label.children(
          "Sort by",
          h.select
            .attrs({ "aria-label": "Sort volumes by" })
            .value(sort)
            .on("change", ({ value }) =>
              StorageMessage.PickedSort({
                column: columns.find(([key]) => key === value)?.[0] ?? sort,
              })
            )
            .children(
              ...columns.map(([key, label]) =>
                h.option.attrs({ value: key }).children(label)
              )
            )
        ),
        h.button
          .class("button", "button-secondary", "button-sm")
          .attrs({ type: "button" })
          .on("click", StorageMessage.PickedSort({ column: sort }))
          .children(dir === "asc" ? "Ascending ↑" : "Descending ↓")
      ),
      filtered.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children("No volumes match these filters.")
        : groups.map(([node, volumes], index) => {
            const name = node ?? "Unassigned";
            const titleId = `storage-machine-${index}`;
            const shared = analyzeSharedDisks(
              node === null ? [] : snapshot.volumes,
              node ?? undefined
            );
            const matching = matchingByMachine.get(node) ?? volumes;
            const summary =
              node === null
                ? undefined
                : summarizeMachineVolumes(matching, node, shared);
            const sharedCount = matching.filter((volume) =>
              shared.byVolume.has(volumeKey(volume))
            ).length;
            return h.section
              .key(JSON.stringify(node))
              .class("storage-machine")
              .attrs({ "aria-labelledby": titleId })
              .children(
                MachineCapacityHeader(h, {
                  canOpenMachine: node !== null && machines.has(node),
                  name,
                  node,
                  sharedCount,
                  summary,
                  titleId,
                  volumeCount: matching.length,
                }),
                VolumeRows(h, {
                  duplicateUsageByVolume: shared.duplicateUsageByVolume,
                  machineName: name,
                  node,
                  range: route.search.range ?? "24h",
                  selectedClaim: route.search.claim,
                  selectedNamespace: route.search.namespace,
                  selectedNode: route.search.node,
                  sharedDisks: shared.byVolume,
                  trends: trends?.series ?? [],
                  volumes: sortVolumes(
                    volumes,
                    sort,
                    dir,
                    trends?.series,
                    node
                  ),
                })
              );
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
          .class("button", "button-secondary", "button-sm")
          .attrs({
            "aria-label": "Previous page",
            disabled: page <= 1 ? "disabled" : undefined,
            type: "button",
          })
          .on("click", StorageMessage.ChangePage({ page: page - 1 }))
          .children("Previous"),
        h.button
          .class("button", "button-secondary", "button-sm")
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
