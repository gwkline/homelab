import { Machine } from "@homelab/domain/machine";
import { PodSummary } from "@homelab/domain/pod";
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
// (transport dropped, backoff in progress, data is ageing), or
// permission-denied (the API refused us; the last data stays on screen
// with this state so a broken cluster never looks like an empty one).
export const WatchStatus = Schema.Literals([
  "live",
  "reconnecting",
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
  // The cluster-level usage trend, in percent of total capacity, for
  // the summary strip's sparklines. Empty until the trend's first
  // answer — an absent trend renders no sparkline, never a flat zero.
  usageTrend: Schema.Struct({
    cpu: Schema.Array(TrendSample),
    memory: Schema.Array(TrendSample),
  }),
  // The usage section degrades as one: when the metrics boundary is
  // unreachable every usage cell renders the same unavailable state
  // instead of per-machine guesses.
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

// One machine's load for the detail page. The states are typed, never
// zeroes: ok (values present), unavailable (VictoriaMetrics
// unreachable, refused, or slow — say so), no-data (it answered, but
// this machine has no samples to show).
export const MachineLoad = Schema.Union([
  Schema.TaggedStruct("ok", {
    cpuHistory: Schema.Array(SeriesPoint),
    cpuPercent: Schema.Finite,
    diskHistory: Schema.Array(SeriesPoint),
    diskPercent: Schema.Finite,
    memoryHistory: Schema.Array(SeriesPoint),
    memoryPercent: Schema.Finite,
  }),
  Schema.TaggedStruct("unavailable", {}),
  Schema.TaggedStruct("no-data", {}),
]);
export type MachineLoad = typeof MachineLoad.Type;

// The machine name is not in the fold's known machines: the load
// surface fails typed rather than querying for a name that cannot
// exist.
export class MachineHistoryError extends Schema.TaggedError<MachineHistoryError>()(
  "MachineHistoryError",
  { machine: Schema.String }
) {}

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
  Rpc.make("GetMachineLoad", {
    error: MachineHistoryError,
    payload: { machine: Schema.String },
    success: MachineLoad,
  })
);
