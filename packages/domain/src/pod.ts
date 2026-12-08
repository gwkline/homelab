import { Schema } from "effect";

// A pod as the panel lists it: enough to place it on a machine, show its
// phase and restarts, and link to a detail view later. Container-level
// detail stays behind its own query when the Kubernetes page needs it.
export const PodSummary = Schema.Struct({
  created: Schema.String,
  name: Schema.String,
  namespace: Schema.String,
  nodeName: Schema.NullOr(Schema.String),
  phase: Schema.String,
  restarts: Schema.Number,
});
export type PodSummary = typeof PodSummary.Type;

// The set the machines detail page shows: every pod the scheduler placed
// on one machine, keyed by the node name the k8s client folds from.
export const PodsOnMachine = Schema.Struct({
  machine: Schema.String,
  pods: Schema.Array(PodSummary),
});
export type PodsOnMachine = typeof PodsOnMachine.Type;
