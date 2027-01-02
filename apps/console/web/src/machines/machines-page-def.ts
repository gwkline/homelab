// The machines page's component definition and its pure helpers: the
// sort model, the status vocabulary, and the age/usage formatting every
// render shares. The view lives in machines-page.ts; the route piece
// and nav entry live in machines-route.ts (leaves).
import type { MachineUsage, MachinesWatch } from "@homelab/api/machines";
import type { TableState } from "@homelab/design/DataTable/States";
import type { Machine } from "@homelab/domain/machine";
import { machineState } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import { Order, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { fleetRoleSummary } from "./fleet-evidence.ts";
import { GetMachineFleet, WatchMachines } from "./queries.ts";
import { MachineSavedFilter } from "./saved-filter-decode.ts";
import { ageOf as sharedAgeOf } from "./time.ts";

export { ageOf } from "./time.ts";

export const SortColumn = Schema.Literals([
  "name",
  "status",
  "roles",
  "ip",
  "cpu",
  "memory",
  "disk",
  "age",
  "change",
]);
export type SortColumn = typeof SortColumn.Type;

const PAGE_SIZE_VALUES = ["2", "5", "10", "25", "50", "100"] as const;
export type PageSize = (typeof PAGE_SIZE_VALUES)[number];

export const MachinesMessage = UiSchema.TaggedEnum({
  ChangePage: { page: Schema.Finite },
  ChangePageSize: { value: Schema.Literals(PAGE_SIZE_VALUES) },
  NormalizePage: { page: Schema.Finite },
  OpenSavedFilter: {},
  PickedSavedFilter: { value: Schema.String },
  PressedRow: { name: Schema.String },
  PressedSort: { column: SortColumn },
  RemoveSavedFilter: {},
  RenameSavedFilter: {},
  ResetFilters: {},
  SaveCurrentFilter: {},
  SavedFiltersStoreFailed: {},
  SavedFiltersStored: {
    feedback: Schema.String,
    filters: Schema.Array(MachineSavedFilter),
    selectedFilter: Schema.String,
  },
  UpdatedFilter: { value: Schema.String },
  UpdatedReadiness: { value: Schema.Literals(["", "ready", "not-ready"]) },
  UpdatedRole: { value: Schema.String },
  UpdatedSavedFilterName: { value: Schema.String },
  UpdatedUnhealthy: { value: Schema.Boolean },
});

export const MachinesPageDef = Html.component({
  message: MachinesMessage,
  model: Schema.Struct({
    feedback: Schema.String,
    nameDraft: Schema.String,
    savedFilters: Schema.Array(MachineSavedFilter),
    selectedFilter: Schema.String,
  }),
  name: "MachinesPage",
  props: Schema.Struct({
    route: AppRoute,
    savedFilters: Schema.Array(MachineSavedFilter),
  }),
  queries: {
    fleet: { args: () => ({}), query: GetMachineFleet },
    machines: { args: () => ({}), query: WatchMachines },
  },
});

const DEFAULT_PAGE_SIZE = 25;
export const PAGE_SIZES = PAGE_SIZE_VALUES.map(Number);

export const pageNumberOf = (raw?: string): number => {
  if (raw === undefined || !/^[1-9]\d*$/u.test(raw)) {
    return 1;
  }
  const page = Number(raw);
  return Number.isSafeInteger(page) ? page : 1;
};

export const pageSizeOf = (raw: string | undefined): number => {
  const pageSize = PAGE_SIZE_VALUES.find((size) => size === raw);
  return pageSize === undefined ? DEFAULT_PAGE_SIZE : Number(pageSize);
};

export const pageSizeValueOf = (raw: string): PageSize | undefined =>
  PAGE_SIZE_VALUES.find((size) => size === raw);

export const pageCountOf = (rowCount: number, pageSize: number): number => {
  const count = Math.ceil(rowCount / pageSize);
  return count === 0 ? 1 : count;
};

export const currentPageOf = (
  raw: string | undefined,
  rowCount: number,
  pageSize: number
): number =>
  pageNumberOf(raw) > pageCountOf(rowCount, pageSize)
    ? pageCountOf(rowCount, pageSize)
    : pageNumberOf(raw);

export const pageUrlValue = (page: number): string | undefined =>
  page <= 1 ? undefined : String(page);

export const statusOf = (machine: Machine): string =>
  machineState(machine) + (machine.cordoned ? " · scheduling paused" : "");

export const statusDataOf = (
  machine: Machine
): "danger" | "ok" | "warn" | "unknown" => {
  if (machineState(machine) === "Readiness unknown") {
    return "unknown";
  }
  if (!machine.ready) {
    return "danger";
  }
  return machine.cordoned ? "warn" : "ok";
};

// What each column sorts by. Usage columns sort numerically; a machine
// with no usage reading always sorts after present values.
type SortValue = string | number | undefined;

const byColumn: Record<
  SortColumn,
  (machine: Machine, usage: ReadonlyMap<string, MachineUsage>) => SortValue
> = {
  age: (machine) => new Date(machine.created).getTime(),
  change: (machine) => {
    const values = (machine.conditions ?? []).flatMap((condition) =>
      condition.lastTransitionTime
        ? [new Date(condition.lastTransitionTime).getTime()]
        : []
    );
    return values.length ? Math.max(...values) : undefined;
  },
  cpu: (machine, usage) => usage.get(machine.name)?.cpuPercent ?? undefined,
  disk: (machine, usage) => usage.get(machine.name)?.diskPercent ?? undefined,
  ip: (machine) => machine.internalIp ?? "",
  memory: (machine, usage) =>
    usage.get(machine.name)?.memoryPercent ?? undefined,
  name: (machine) => machine.name,
  roles: (machine) => machine.roles.join(","),
  status: (machine) => statusOf(machine),
};

const compareValues = (left: string | number, right: string | number): number =>
  typeof left === "number" && typeof right === "number"
    ? left - right
    : Order.String(String(left), String(right));

export const machineOrder = (
  column: SortColumn,
  dir: "asc" | "desc",
  usage: ReadonlyMap<string, MachineUsage>,
  fleet?: ReadonlyMap<string, MachineFleetHost>
): ((left: Machine, right: Machine) => number) => {
  const keyOf =
    column === "roles" && fleet !== undefined
      ? (machine: Machine) => fleetRoleSummary(machine, fleet)
      : byColumn[column];
  return (left, right) => {
    const a = keyOf(left, usage);
    const b = keyOf(right, usage);
    if (a === undefined || b === undefined) {
      if (a === b) {
        return 0;
      }
      return a === undefined ? 1 : -1;
    }
    const order = compareValues(a, b);
    return dir === "asc" ? order : -order;
  };
};

export const lastChangeOf = (machine: Machine, asOf: string | null): string => {
  const [latest] = (machine.conditions ?? [])
    .flatMap((condition) =>
      condition.lastTransitionTime === undefined ||
      condition.lastTransitionTime === null
        ? []
        : [condition.lastTransitionTime]
    )
    .toSorted((a, b) => new Date(b).getTime() - new Date(a).getTime());
  return latest === undefined ? "Unknown" : sharedAgeOf(latest, asOf);
};

export const streamLabelOf = (
  watch: MachinesWatch,
  transport:
    | "live"
    | "reconnecting"
    | "unconfirmed"
    | "down"
    | "denied"
    | "connecting"
): string => {
  let state = "Disconnected";
  if (transport === "live") {
    state = "Live";
  } else if (transport === "unconfirmed") {
    state = "Not confirmed live";
  } else if (transport === "reconnecting") {
    state = "Reconnecting";
  } else if (transport === "denied") {
    state = "Access denied";
  } else if (transport === "connecting") {
    state = "Waiting";
  }
  return watch.lastUpdatedAt === null
    ? `${state} · age unknown`
    : `${state} · ${new Date(watch.lastUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
};

// The source's story mapped onto the states layer's vocabulary: the
// fold's own state decides, and the stale sentence carries the data's
// own "as of", never the wall clock.
export const tableStateOf = (reading: Reading<MachinesWatch>): TableState => {
  if (reading.state === "connecting") {
    return { kind: "loading" };
  }
  if (reading.state === "denied") {
    return {
      kind: "error",
      reason:
        "The Kubernetes API refused this read — the list below is the last known state.",
    };
  }
  if (reading.state === "down" || reading.state === "reconnecting") {
    return {
      kind: "stale",
      since:
        reading.asOf === null
          ? undefined
          : `as of ${new Date(reading.asOf).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}`,
    };
  }
  if (reading.asOf === null) {
    return { kind: "loading" };
  }
  return { kind: "live" };
};
