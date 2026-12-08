import { Machine } from "@homelab/domain/machine";
import { PodsOnMachine } from "@homelab/domain/pod";
import { SeriesPoint } from "@homelab/domain/series";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

// The history window the detail chart serves, fixed so the client and the
// server agree without negotiating.
export const HistoryHours = 24;

// One machine's live load as the detail page reads it: the two series the
// chart draws and the instant readings the header shows. Values are
// percentages because that is what the page paints.
export const MachineLoad = Schema.Struct({
  cpuHistory: Schema.Array(SeriesPoint),
  cpuPercent: Schema.Finite,
  memoryHistory: Schema.Array(SeriesPoint),
  memoryPercent: Schema.Finite,
});
export type MachineLoad = typeof MachineLoad.Type;

export class MachineHistoryError extends Schema.TaggedError<MachineHistoryError>()(
  "MachineHistoryError",
  {
    machine: Schema.String,
  }
) {}

// The panel's machine contract, one RpcGroup shared by server and client.
// Every stream element replaces the whole entry value: the server folds
// Kubernetes events once and pushes whole-collection state, so the client
// never reconciles partial updates.
export const MachinesRpcs = RpcGroup.make(
  Rpc.make("WatchMachines", {
    stream: true,
    success: Schema.Array(Machine),
  }),
  Rpc.make("WatchMachinePods", {
    payload: { machine: Schema.String },
    stream: true,
    success: PodsOnMachine,
  }),
  Rpc.make("GetMachineLoad", {
    error: MachineHistoryError,
    payload: { machine: Schema.String },
    success: MachineLoad,
  })
);
