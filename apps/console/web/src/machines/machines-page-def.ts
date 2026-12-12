// The machines page's component definition and its pure helpers: the
// sort model, the status vocabulary, and the age/usage formatting every
// render shares. The view lives in machines-page.ts; the route piece
// and nav entry live in machines-route.ts (leaves).
import type { MachineUsage, MachinesWatch } from "@homelab/api/machines";
import type { TableState } from "@homelab/design/DataTable/States";
import type { FreshnessSource } from "@homelab/design/Freshness";
import type { Machine } from "@homelab/domain/machine";
import { Order, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchMachines } from "./queries.ts";

export const SortColumn = Schema.Literals([
  "name",
  "status",
  "roles",
  "ip",
  "cpu",
  "memory",
  "disk",
  "age",
]);
export type SortColumn = typeof SortColumn.Type;

export const MachinesMessage = UiSchema.TaggedEnum({
  PressedRow: { name: Schema.String },
  PressedSort: { column: SortColumn },
  UpdatedFilter: { value: Schema.String },
});

export const MachinesPageDef = Html.component({
  message: MachinesMessage,
  model: Schema.Struct({}),
  name: "MachinesPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    machines: { args: () => ({}), query: WatchMachines },
  },
});

// The row headline: a cordoned ready node is still serving, a not-ready
// node is the alarm — colour never carries this alone, the word does.
export const statusOf = (machine: Machine): string => {
  if (!machine.ready) {
    return "NotReady";
  }
  return machine.cordoned ? "Cordon" : "Ready";
};

// The colour behind the word, as the table's data attribute: the same
// branch order the word itself speaks, never colour alone.
export const statusDataOf = (machine: Machine): "danger" | "ok" | "warn" => {
  if (!machine.ready) {
    return "danger";
  }
  return machine.cordoned ? "warn" : "ok";
};

// What each column sorts by. Usage columns sort numerically; a machine
// with no usage reading sorts as -Infinity so absence sinks instead of
// masquerading as a value.
type SortValue = string | number;

const byColumn: Record<
  SortColumn,
  (machine: Machine, usage: ReadonlyMap<string, MachineUsage>) => SortValue
> = {
  age: (machine) => new Date(machine.created).getTime(),
  cpu: (machine, usage) => usage.get(machine.name)?.cpuPercent ?? -Infinity,
  disk: (machine, usage) => usage.get(machine.name)?.diskPercent ?? -Infinity,
  ip: (machine) => machine.internalIp ?? "",
  memory: (machine, usage) =>
    usage.get(machine.name)?.memoryPercent ?? -Infinity,
  name: (machine) => machine.name,
  roles: (machine) => machine.roles.join(","),
  status: (machine) => statusOf(machine),
};

const compareValues = (left: SortValue, right: SortValue): number =>
  typeof left === "number" && typeof right === "number"
    ? left - right
    : Order.String(String(left), String(right));

export const machineOrder = (
  column: SortColumn,
  dir: "asc" | "desc",
  usage: ReadonlyMap<string, MachineUsage>
): ((left: Machine, right: Machine) => number) => {
  const keyOf = byColumn[column];
  const asc = (left: Machine, right: Machine) =>
    compareValues(keyOf(left, usage), keyOf(right, usage));
  return dir === "asc" ? asc : (left, right) => asc(right, left);
};

// Age measured against the data's own timestamp, not the wall clock: a
// stale envelope shows the age it actually knows, and no render reads the
// clock. "—" until the first event has arrived.
export const ageOf = (iso: string, asOf: string | null): string => {
  if (asOf === null) {
    return "—";
  }
  const ms = new Date(asOf).getTime() - new Date(iso).getTime();
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) {
    return `${days}d`;
  }
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) {
    return `${hours}h`;
  }
  return `${Math.max(0, Math.floor(ms / 60_000))}m`;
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
  return { kind: "live" };
};

// The freshness word the header carries: the fold's own source states,
// in the freshness vocabulary's terms.
export const freshnessOf = (
  reading: Reading<MachinesWatch>
): FreshnessSource => {
  if (reading.state === "denied") {
    return "denied";
  }
  if (reading.state === "reconnecting") {
    return "reconnecting";
  }
  return "live";
};
