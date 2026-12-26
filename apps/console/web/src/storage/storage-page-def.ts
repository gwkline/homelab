import type {
  StorageRange,
  StorageObservation,
  StorageValue,
  StorageVolume,
  StorageTrendSeries,
} from "@homelab/api/storage";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ActionControls } from "../action-controls.ts";
import { savedViewsChild } from "../collection-saved-views/component.ts";
import { readQuery } from "../data/reading.ts";
import { WatchMachines } from "../machines/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { GetBackupStatus } from "./get-backup-status.ts";
import { GetPvcStatus } from "./get-pvc-status.ts";
import { LocalDiskPanelLive } from "./local-disk-panel.ts";
import { GetStorage, GetStorageTrends, GetVolumeHistory } from "./queries.ts";
import {
  backupActions,
  pvcActions,
  pvcTarget,
} from "./storage-action-choices.ts";

export const StorageSort = Schema.Literals([
  "claim",
  "namespace",
  "used",
  "available",
  "capacity",
  "utilization",
  "growth",
]);
export type StorageSort = typeof StorageSort.Type;

export const StorageMessage = UiSchema.TaggedEnum({
  ChangeMap: { growth: Schema.Boolean },
  ChangeNamespace: { value: Schema.String },
  ChangeNode: { value: Schema.String },
  ChangePage: { page: Schema.Finite },
  ChangePageSize: { value: Schema.Literals(["10", "25", "50", "100"]) },
  ChangeRange: { value: Schema.Literals(["1h", "6h", "24h", "7d"]) },
  ClearSelection: {},
  HoveredHistory: { at: Schema.NullOr(Schema.Finite) },
  LocalDiskPanelChanged: {},
  PickedSort: { column: StorageSort },
  ResetFilters: {},
  SelectedVolume: {
    claim: Schema.String,
    namespace: Schema.String,
    node: Schema.optional(Schema.String),
  },
  UpdatedFilter: { value: Schema.String },
});

const rangeOf = (route: AppRoute): StorageRange =>
  route._tag === "Storage" ? (route.search.range ?? "24h") : "24h";

export const StoragePageDef = Html.component({
  children: ($) => ({
    backupActions: Component.child(ActionControls, {
      key: "backup",
      props: {
        actions: backupActions(liveData(readQuery($.queries.backup))),
        initial: null,
      },
    }),
    localDisk: Component.child(LocalDiskPanelLive, {
      onEmit: () => StorageMessage.LocalDiskPanelChanged(),
      props: { route: $.props.route },
    }),
    pvcActions: Component.child(ActionControls, {
      key: "pvc",
      props: {
        actions: pvcActions(
          liveData(readQuery($.queries.pvc)),
          liveData(readQuery($.queries.backup))
        ),
        initial: null,
      },
    }),
    savedViews: savedViewsChild(
      $.props.route._tag === "Storage" ? "storage" : null,
      $.props.route._tag === "Storage" ? $.props.route.search : {}
    ),
  }),
  message: StorageMessage,
  model: Schema.Struct({ historyHoverAt: Schema.NullOr(Schema.Finite) }),
  name: "StoragePage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    backup: { args: () => ({}), query: GetBackupStatus },
    history: {
      args: ({ props }) =>
        props.route._tag === "Storage"
          ? {
              claim: props.route.search.claim ?? "",
              namespace: props.route.search.namespace ?? "",
              ...(props.route.search.node === undefined
                ? {}
                : { node: props.route.search.node }),
              range: props.route.search.range ?? ("24h" as const),
            }
          : { claim: "", namespace: "", range: "24h" as const },
      query: GetVolumeHistory,
    },
    machines: { args: () => ({}), query: WatchMachines },
    pvc: {
      args: ({ props }) => pvcTarget(props.route),
      query: GetPvcStatus,
    },
    storage: { args: () => ({}), query: GetStorage },
    trends: {
      args: ({ props }) => ({ range: rangeOf(props.route) }),
      query: GetStorageTrends,
    },
  },
});

const liveData = <A>(reading: { state: string; data: A | null }) =>
  reading.state === "live" ? reading.data : null;

const observedValue = (value: StorageValue): number | undefined =>
  value._tag === "observed" ? value.value : undefined;

export const utilizationOf = (
  observation: StorageObservation
): number | undefined => {
  const used = observedValue(observation.used);
  const capacity = observedValue(observation.capacity);
  if (
    used === undefined ||
    capacity === undefined ||
    capacity <= 0 ||
    used > capacity
  ) {
    return undefined;
  }
  return (used / capacity) * 100;
};

export const observationOf = (
  volume: StorageVolume,
  node?: string | null
): StorageObservation | undefined => {
  const observations =
    node === undefined
      ? [...volume.observations]
      : volume.observations.filter((observation) => observation.node === node);
  const score = (observation: StorageObservation) =>
    utilizationOf(observation) ?? -1;
  return observations.toSorted((a, b) => score(b) - score(a))[0];
};

export interface StorageChange {
  readonly bytes: number;
  readonly percent: number | null;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly firstBytes: number;
  readonly lastBytes: number;
  readonly node: string | null;
}

export const changeOf = (
  series: Pick<StorageTrendSeries, "node" | "points">
): StorageChange | undefined => {
  const first = series.points.at(0);
  const last = series.points.at(-1);
  if (first === undefined || last === undefined || first.at >= last.at) {
    return undefined;
  }
  return {
    bytes: last.value - first.value,
    firstAt: first.at,
    firstBytes: first.value,
    lastAt: last.at,
    lastBytes: last.value,
    node: series.node,
    percent:
      first.value > 0 ? ((last.value - first.value) / first.value) * 100 : null,
  };
};

export const fastestChangeOf = (
  volume: StorageVolume,
  trends: readonly StorageTrendSeries[],
  node?: string | null
):
  | { readonly series: StorageTrendSeries; readonly change: StorageChange }
  | undefined =>
  trends
    .filter(
      (series) =>
        series.namespace === volume.namespace &&
        series.claim === volume.claim &&
        (node === undefined || series.node === node)
    )
    .flatMap((series) => {
      const change = changeOf(series);
      return change === undefined ? [] : [{ change, series }];
    })
    .toSorted((a, b) => b.change.bytes - a.change.bytes)[0];

export const volumeSortValueOf = (
  volume: StorageVolume,
  column: StorageSort,
  trends: readonly StorageTrendSeries[],
  node?: string | null
): number | string | undefined => {
  const observation = observationOf(volume, node);
  if (column === "claim") {
    return volume.claim;
  }
  if (column === "namespace") {
    return volume.namespace;
  }
  if (observation === undefined) {
    return undefined;
  }
  if (column === "utilization") {
    return utilizationOf(observation);
  }
  if (column === "used") {
    return observedValue(observation.used);
  }
  if (column === "available") {
    return observedValue(observation.available);
  }
  if (column === "capacity") {
    return observedValue(observation.capacity);
  }
  return fastestChangeOf(volume, trends, node)?.change.bytes;
};

export const sortVolumes = (
  volumes: readonly StorageVolume[],
  column: StorageSort,
  direction: "asc" | "desc",
  trends: readonly StorageTrendSeries[] = [],
  node?: string | null
): readonly StorageVolume[] =>
  [...volumes].toSorted((a, b) => {
    const left = volumeSortValueOf(a, column, trends, node);
    const right = volumeSortValueOf(b, column, trends, node);
    return compareVolumeSortValues(left, right, direction);
  });

export const compareVolumeSortValues = (
  left: number | string | undefined,
  right: number | string | undefined,
  direction: "asc" | "desc"
) => {
  if (left === undefined || right === undefined) {
    return Number(left === undefined) - Number(right === undefined);
  }
  const order =
    typeof left === "string" && typeof right === "string"
      ? left.localeCompare(right)
      : Number(left) - Number(right);
  return direction === "asc" ? order : -order;
};

export const filterVolumes = (
  volumes: readonly StorageVolume[],
  filter: string,
  namespace?: string,
  node?: string
): readonly StorageVolume[] => {
  const normalized = filter.trim().toLowerCase();
  return volumes.filter((volume) => {
    if (namespace !== undefined && volume.namespace !== namespace) {
      return false;
    }
    if (
      node !== undefined &&
      !volume.observations.some((observation) => observation.node === node)
    ) {
      return false;
    }
    return (
      normalized === "" ||
      `${volume.namespace}/${volume.claim}`.toLowerCase().includes(normalized)
    );
  });
};

export const pageNumberOf = (raw?: string): number => {
  if (raw === undefined || !/^[1-9]\d*$/u.test(raw)) {
    return 1;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : 1;
};

export const pageSizeOf = (raw?: string): number =>
  raw === "10" || raw === "25" || raw === "50" || raw === "100"
    ? Number(raw)
    : 25;

export const pageCountOf = (count: number, size: number): number =>
  Math.ceil(count / size) >= 1 ? Math.ceil(count / size) : 1;
