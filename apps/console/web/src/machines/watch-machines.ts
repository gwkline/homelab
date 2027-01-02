import { MachinesRpcs } from "@homelab/api/machines";
import { Layer } from "effect";
import { UiRpc } from "effect/ui";

import { MachineReads } from "./machine-reads.ts";

// The whole live table as one query entry: every element is the whole
// collection, UiRpc handles transport and reconnect, and persist lets a
// reload render the last state from local storage while the stream
// reopens.
export class WatchMachines extends UiRpc.StreamService<WatchMachines>()(
  "machines/WatchMachines",
  {
    client: MachineReads,
    group: MachinesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchMachines",
  }
) {}

export const WatchMachinesLayer = WatchMachines.layer.pipe(
  Layer.provide(MachineReads.layer)
);
