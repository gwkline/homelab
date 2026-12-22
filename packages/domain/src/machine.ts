import { Schema } from "effect";

// One row of a node's status.conditions as Console reads it: the API's
// own literal states, nothing more.
export const MachineCondition = Schema.Struct({
  lastTransitionTime: Schema.optional(Schema.NullOr(Schema.String)),
  reason: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.Literals(["True", "False", "Unknown"]),
  type: Schema.String,
});
export type MachineCondition = typeof MachineCondition.Type;

// A machine as Console presents it: the projection of a Kubernetes node
// the whole UI works from. The k8s boundary decodes into this and defaults
// anything the API omitted.
export const Machine = Schema.Struct({
  arch: Schema.String,
  // Optional for snapshots persisted before condition details were added.
  conditions: Schema.optional(Schema.Array(MachineCondition)),
  // Cordon holds new pods but the node keeps serving; the UI shows it
  // beside ready rather than folding it in, because both matter.
  cordoned: Schema.Boolean,
  cpuCores: Schema.Finite,
  // ISO 8601, as the API returns it.
  created: Schema.String,
  internalIp: Schema.NullOr(Schema.String),
  kernelVersion: Schema.String,
  kubeletVersion: Schema.String,
  memoryBytes: Schema.Finite,
  name: Schema.String,
  os: Schema.String,
  podCapacity: Schema.Finite,
  ready: Schema.Boolean,
  roles: Schema.Array(Schema.String),
});
export type Machine = typeof Machine.Type;

export const machineState = (
  machine: Pick<Machine, "ready" | "conditions">
) => {
  if (machine.ready) {
    return "Ready";
  }
  return machine.conditions?.some(
    (c) => c.type === "Ready" && c.status === "Unknown"
  )
    ? "Readiness unknown"
    : "Not ready";
};
