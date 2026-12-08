import { Schema } from "effect";

// One row of a node's status.conditions as the panel reads it: a type, a
// status, and no more. The raw condition objects carry extra fields the
// panel never shows, so the boundary decodes into this.
export const MachineCondition = Schema.Struct({
  status: Schema.String,
  type: Schema.String,
});
export type MachineCondition = typeof MachineCondition.Type;

// A machine as the panel presents it: the projection of a Kubernetes node
// the whole UI works from. Every field is optional-safe at the boundary;
// the k8s client fills what the API guarantees and defaults the rest.
export const Machine = Schema.Struct({
  arch: Schema.String,
  conditions: Schema.Array(MachineCondition),
  // Cordon holds new pods but the node keeps serving; the UI shows it
  // beside ready rather than folding it in, because both matter.
  cordoned: Schema.Boolean,
  cpuCores: Schema.Number,
  // ISO 8601, as the API returns it.
  created: Schema.String,
  internalIp: Schema.NullOr(Schema.String),
  kernelVersion: Schema.String,
  kubeletVersion: Schema.String,
  memoryBytes: Schema.Number,
  name: Schema.String,
  os: Schema.String,
  podCapacity: Schema.Number,
  ready: Schema.Boolean,
  roles: Schema.Array(Schema.String),
});
export type Machine = typeof Machine.Type;
