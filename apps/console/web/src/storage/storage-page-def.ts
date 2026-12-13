import type { MachinesWatch } from "@homelab/api/machines";
import type {
  StorageObservation,
  StorageValue,
  StorageVolume,
} from "@homelab/api/storage";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { WatchMachines } from "../machines/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { GetStorage, GetVolumeHistory } from "./queries.ts";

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
  ChangePage: { page: Schema.Finite },
  ChangePageSize: { value: Schema.Literals(["10", "25", "50", "100"]) },
  ClearSelection: {},
  HoveredHistory: { at: Schema.NullOr(Schema.Finite) },
  PickedSort: { column: StorageSort },
  SelectedVolume: { claim: Schema.String, namespace: Schema.String },
  UpdatedFilter: { value: Schema.String },
});

export const StoragePageDef = Html.component({
  children: ($) => ({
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
    history: {
      args: ({ props }) =>
        props.route._tag === "Storage"
          ? {
              claim: props.route.search.claim ?? "",
              namespace: props.route.search.namespace ?? "",
            }
          : { claim: "", namespace: "" },
      query: GetVolumeHistory,
    },
    machines: { args: () => ({}), query: WatchMachines },
    storage: { args: () => ({}), query: GetStorage },
  },
});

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
  volume: StorageVolume
): StorageObservation | undefined => {
  const observations = [...volume.observations];
  const score = (observation: StorageObservation) =>
    utilizationOf(observation) ?? -1;
  return observations.toSorted((a, b) => score(b) - score(a))[0];
};

const numericOf = (
  volume: StorageVolume,
  column: StorageSort
): number | string | undefined => {
  const observation = observationOf(volume);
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
  return observedValue(observation.growthBytes24h);
};

export const sortVolumes = (
  volumes: readonly StorageVolume[],
  column: StorageSort,
  direction: "asc" | "desc"
): readonly StorageVolume[] =>
  [...volumes].toSorted((a, b) => {
    const left = numericOf(a, column);
    const right = numericOf(b, column);
    if (left === undefined) {
      return right === undefined ? 0 : 1;
    }
    if (right === undefined) {
      return -1;
    }
    const order =
      typeof left === "string" && typeof right === "string"
        ? left.localeCompare(right)
        : Number(left) - Number(right);
    return direction === "asc" ? order : -order;
  });

export const filterVolumes = (
  volumes: readonly StorageVolume[],
  filter: string
): readonly StorageVolume[] => {
  const normalized = filter.trim().toLowerCase();
  if (normalized === "") {
    return volumes;
  }
  return volumes.filter(({ claim, namespace }) =>
    `${namespace}/${claim}`.toLowerCase().includes(normalized)
  );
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

export const machineSetOf = (
  watch: MachinesWatch | undefined
): ReadonlySet<string> =>
  new Set((watch?.machines ?? []).map(({ name }) => name));
