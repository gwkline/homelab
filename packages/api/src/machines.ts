import { Machine } from "@homelab/domain/machine";
import { MachineFleetSnapshot } from "@homelab/domain/machine-fleet";
import { Pod, PodSummary } from "@homelab/domain/pod";
import { SeriesPoint } from "@homelab/domain/series";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

// The history window the detail chart serves, fixed so the client and the
// server agree without negotiating.
export const HistoryHours = 24;

// One machine's usage as the list reads it. Each reading is
// independently present or absent — a node whose kubelet reports CPU
// and memory but has no PersistentVolumeClaim still shows two of the
// three. Absence is the state, never a zero wearing the shape of a
// reading.
export const MachineUsage = Schema.Struct({
  cpuPercent: Schema.optional(Schema.Finite),
  diskPercent: Schema.optional(Schema.Finite),
  memoryPercent: Schema.optional(Schema.Finite),
  name: Schema.String,
});
export type MachineUsage = typeof MachineUsage.Type;

// A reading that cannot be true: over capacity means the query or the
// capacity is wrong, so it is surfaced here instead of being clamped
// into a number that was never measured.
export const MachineUsageIssue = Schema.Struct({
  field: Schema.Literals(["cpu", "memory", "disk"]),
  name: Schema.String,
  value: Schema.Finite,
});
export type MachineUsageIssue = typeof MachineUsageIssue.Type;

// One point of the cluster-level usage trend the summary strip
// sparklines plot: an epoch-millisecond timestamp and a percent of the
// whole cluster's capacity. The trend is capacity-weighted by
// construction — it is the cluster's totals against the cluster's own
// capacity, not an average of averages.
export const TrendSample = Schema.Struct({
  at: Schema.Finite,
  value: Schema.Finite,
});
export type TrendSample = typeof TrendSample.Type;

// Why a watch stream last changed: live (events flowing), reconnecting
// (transport dropped, backoff in progress, data is ageing), unconfirmed
// (rows and changes arrive, but the watch has not yet shown it is healthy), or
// permission-denied (the API refused us; the last data stays on screen
// with this state so a broken cluster never looks like an empty one).
export const WatchStatus = Schema.Literals([
  "live",
  "reconnecting",
  "unconfirmed",
  "permission-denied",
]);
export type WatchStatus = typeof WatchStatus.Type;

// Every stream element is the whole entry: status, the collection, and
// the age of the data. lastUpdatedAt is the last event's time; since is
// when the current status began, so the UI can say "reconnecting for 40s".
export const MachinesWatch = Schema.Struct({
  lastUpdatedAt: Schema.NullOr(Schema.String),
  machines: Schema.Array(Machine),
  since: Schema.NullOr(Schema.String),
  status: WatchStatus,
  usage: Schema.Array(MachineUsage),
  usageIssues: Schema.Array(MachineUsageIssue),
  // The metrics clock is independent of the Kubernetes watch clock.
  // A failed poll keeps the last successful readings and this timestamp.
  usageLastUpdatedAt: Schema.NullOr(Schema.String),
  // The cluster-level usage trend, in percent of total capacity, for
  // the summary strip's sparklines. Empty until the trend's first
  // answer — an absent trend renders no sparkline, never a flat zero.
  usageTrend: Schema.Struct({
    cpu: Schema.Array(TrendSample),
    cpuStale: Schema.Boolean,
    memory: Schema.Array(TrendSample),
    memoryStale: Schema.Boolean,
  }),
  // The usage section degrades as one: when the metrics boundary is
  // unreachable, the UI marks the last successful readings stale and
  // never presents them as fresh.
  usageUnavailable: Schema.Boolean,
});
export type MachinesWatch = typeof MachinesWatch.Type;

export const PodsWatch = Schema.Struct({
  lastUpdatedAt: Schema.NullOr(Schema.String),
  pods: Schema.Array(PodSummary),
  since: Schema.NullOr(Schema.String),
  status: WatchStatus,
});
export type PodsWatch = typeof PodsWatch.Type;

export const PodDetailWatch = Schema.Struct({
  availability: Schema.Literals(["loading", "found", "missing", "unavailable"]),
  lastUpdatedAt: Schema.NullOr(Schema.String),
  pod: Schema.NullOr(Pod),
  since: Schema.NullOr(Schema.String),
  status: WatchStatus,
});
export type PodDetailWatch = typeof PodDetailWatch.Type;

export const MachineMetric = Schema.Union([
  Schema.TaggedStruct("ok", { value: Schema.Finite }),
  Schema.TaggedStruct("no-samples", {}),
  Schema.TaggedStruct("failed", {}),
]);
export type MachineMetric = typeof MachineMetric.Type;
export const MachineHistory = Schema.Union([
  Schema.TaggedStruct("ok", { points: Schema.Array(SeriesPoint) }),
  Schema.TaggedStruct("no-samples", {}),
  Schema.TaggedStruct("failed", {}),
]);
export type MachineHistory = typeof MachineHistory.Type;
export const machineHistoryStepSeconds = 300;
export const MachineLoad = Schema.Struct({
  cpu: MachineMetric,
  cpuHistory: MachineHistory,
  disk: MachineMetric,
  diskHistory: MachineHistory,
  memory: MachineMetric,
  memoryHistory: MachineHistory,
  // Server query boundary in milliseconds, independent of the newest sample.
  queriedAt: Schema.optional(Schema.Finite),
});
export type MachineLoad = typeof MachineLoad.Type;

// The machine name is not in the fold's known machines: the load
// surface fails typed rather than querying for a name that cannot
// exist.
export class MachineHistoryError extends Schema.TaggedError<MachineHistoryError>()(
  "MachineHistoryError",
  { machine: Schema.String }
) {}

export const FleetSnapshotResponse = Schema.Struct({
  checkedAt: Schema.String,
  message: Schema.NullOr(Schema.String),
  snapshot: Schema.NullOr(MachineFleetSnapshot),
  status: Schema.Literals([
    "unconfigured",
    "ok",
    "stale",
    "malformed",
    "unreadable",
  ]),
});
export type FleetSnapshotResponse = typeof FleetSnapshotResponse.Type;

// The panel's machine contract, one RpcGroup shared by server and
// client. Every stream element replaces the entry value: the server
// folds Kubernetes and metrics once and pushes whole envelopes.
export const MachinesRpcs = RpcGroup.make(
  Rpc.make("WatchMachines", {
    stream: true,
    success: MachinesWatch,
  }),
  Rpc.make("WatchMachinePods", {
    payload: { machine: Schema.String },
    stream: true,
    success: PodsWatch,
  }),
  Rpc.make("WatchPods", {
    stream: true,
    success: PodsWatch,
  }),
  Rpc.make("WatchPod", {
    payload: { name: Schema.String, namespace: Schema.String },
    stream: true,
    success: PodDetailWatch,
  }),
  Rpc.make("GetMachineLoad", {
    error: MachineHistoryError,
    payload: { machine: Schema.String },
    success: MachineLoad,
  }),
  Rpc.make("GetMachineFleetSnapshot", { success: FleetSnapshotResponse })
);
