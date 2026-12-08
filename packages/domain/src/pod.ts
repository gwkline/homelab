import { Schema } from "effect";

// A pod as the panel lists it: enough to place it on a machine, show its
// phase and restarts, and say why a container is stuck when one is. The
// phase is the API's own literal set; waitingReason is the first waiting
// container's reason (CrashLoopBackOff and friends), because the phase
// alone stays "Running" while a container restarts in place.
export const PodPhase = Schema.Literals([
  "Pending",
  "Running",
  "Succeeded",
  "Failed",
  "Unknown",
]);

export const PodSummary = Schema.Struct({
  created: Schema.String,
  name: Schema.String,
  namespace: Schema.String,
  nodeName: Schema.NullOr(Schema.String),
  phase: PodPhase,
  restarts: Schema.Finite,
  waitingReason: Schema.NullOr(Schema.String),
});
export type PodSummary = typeof PodSummary.Type;

// The set the machines detail page shows: every pod the scheduler placed
// on one machine.
export const PodsOnMachine = Schema.Struct({
  machine: Schema.String,
  pods: Schema.Array(PodSummary),
});
export type PodsOnMachine = typeof PodsOnMachine.Type;
